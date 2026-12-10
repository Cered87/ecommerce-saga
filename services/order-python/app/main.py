"""Order Service (Python · FastAPI).

- POST /orders crea el pedido en PENDING y publica order.created (vía outbox).
- Consume order.commands: order.confirm / order.cancel, enviados por el orquestador.
- Publica order.confirmed / order.cancelled en domain.events.
"""
import asyncio
import json
import logging
import os
import uuid
from contextlib import asynccontextmanager
from typing import Literal

import aio_pika
import asyncpg
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .messaging import add_to_outbox, already_processed, envelope, outbox_relay

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("order")

AMQP_URL = os.getenv("AMQP_URL", "amqp://saga:saga@localhost:5672/ecommerce")

SCHEMA = """
CREATE TABLE IF NOT EXISTS orders (
    id            uuid PRIMARY KEY,
    customer_id   text        NOT NULL,
    status        text        NOT NULL,      -- pending | confirmed | cancelled
    total_cents   bigint      NOT NULL,
    currency      char(3)     NOT NULL,
    snapshot      jsonb       NOT NULL,
    reason        text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS outbox (
    id            bigserial PRIMARY KEY,
    message_id    uuid        NOT NULL UNIQUE,
    exchange      text        NOT NULL,
    routing_key   text        NOT NULL,
    body          text        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    published_at  timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_pending ON outbox (id) WHERE published_at IS NULL;
CREATE TABLE IF NOT EXISTS processed_messages (
    message_id    uuid PRIMARY KEY,
    processed_at  timestamptz NOT NULL DEFAULT now()
);
"""


# ---------- API ----------
class Item(BaseModel):
    sku: str
    qty: int = Field(ge=1)
    # En producción el precio se toma de Catalog, no del cliente.
    unit_price_cents: int = Field(ge=0)


class Address(BaseModel):
    line1: str
    city: str
    country: str = Field(pattern=r"^[A-Z]{2}$")


class CreateOrder(BaseModel):
    customer_id: str
    items: list[Item] = Field(min_length=1)
    currency: str = Field(default="USD", pattern=r"^[A-Z]{3}$")
    payment_token: str
    shipping_address: Address


class OrderOut(BaseModel):
    order_id: str
    status: Literal["pending", "confirmed", "cancelled"]
    total_cents: int
    currency: str
    reason: str | None = None


state: dict = {}


@asynccontextmanager
async def lifespan(_: FastAPI):
    pool = await asyncpg.create_pool(min_size=1, max_size=10)
    async with pool.acquire() as conn:
        await conn.execute(SCHEMA)
    connection = await aio_pika.connect_robust(AMQP_URL, client_properties={"connection_name": "order-service"})
    publish_channel = await connection.channel(publisher_confirms=True)
    consume_channel = await connection.channel()
    await consume_channel.set_qos(prefetch_count=10)
    stop = asyncio.Event()
    relay = asyncio.create_task(outbox_relay(pool, publish_channel, stop))
    queue = await consume_channel.get_queue("order.commands", ensure=False)
    tag = await queue.consume(lambda m: handle_command(pool, m))
    state["pool"] = pool
    log.info("order-service ready")
    yield
    await queue.cancel(tag)
    stop.set()
    await relay
    await connection.close()
    await pool.close()


app = FastAPI(title="Order Service", lifespan=lifespan)


@app.post("/orders", status_code=202, response_model=OrderOut)
async def create_order(req: CreateOrder) -> OrderOut:
    order_id = str(uuid.uuid4())
    total = sum(i.qty * i.unit_price_cents for i in req.items)
    snapshot = {"order_id": order_id, "total_cents": total, **req.model_dump()}
    pool: asyncpg.Pool = state["pool"]
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute(
            """INSERT INTO orders (id, customer_id, status, total_cents, currency, snapshot)
               VALUES ($1, $2, 'pending', $3, $4, $5)""",
            uuid.UUID(order_id), req.customer_id, total, req.currency, json.dumps(snapshot),
        )
        # El pedido y su evento se guardan en la misma transacción (outbox pattern).
        # saga_id = order_id: hay una Saga por pedido.
        await add_to_outbox(conn, "domain.events", "order.created",
                            envelope("order.created", snapshot, saga_id=order_id))
    log.info("order %s created, total=%s", order_id, total)
    return OrderOut(order_id=order_id, status="pending", total_cents=total, currency=req.currency)


@app.get("/orders/{order_id}", response_model=OrderOut)
async def get_order(order_id: uuid.UUID) -> OrderOut:
    row = await state["pool"].fetchrow(
        "SELECT id, status, total_cents, currency, reason FROM orders WHERE id = $1", order_id)
    if not row:
        raise HTTPException(404, "order not found")
    return OrderOut(order_id=str(row["id"]), status=row["status"], total_cents=row["total_cents"],
                    currency=row["currency"], reason=row["reason"])


@app.get("/health")
async def health() -> dict:
    return {"status": "ok"}


# ---------- Comandos del orquestador ----------
TRANSITIONS = {"order.confirm": ("confirmed", "order.confirmed"),
               "order.cancel": ("cancelled", "order.cancelled")}


async def handle_command(pool: asyncpg.Pool, message: aio_pika.abc.AbstractIncomingMessage) -> None:
    try:
        env = json.loads(message.body)
        new_status, event_type = TRANSITIONS[env["type"]]
        order_id = env["payload"]["order_id"]
        reason = env["payload"].get("reason")
        async with pool.acquire() as conn, conn.transaction():
            if await already_processed(conn, env["message_id"]):
                log.info("duplicate %s ignored", env["message_id"])
            else:
                # Solo se sale de PENDING una vez: un comando tardío no cambia un pedido ya cerrado.
                row = await conn.fetchrow(
                    """UPDATE orders SET status = $2, reason = $3, updated_at = now()
                       WHERE id = $1 AND status = 'pending'
                       RETURNING customer_id""",
                    uuid.UUID(order_id), new_status, reason)
                if row:
                    await add_to_outbox(conn, "domain.events", event_type, envelope(
                        event_type,
                        {"order_id": order_id, "customer_id": row["customer_id"],
                         "status": new_status, "reason": reason},
                        saga_id=env.get("saga_id")))
                    log.info("order %s -> %s", order_id, new_status)
        await message.ack()
    except Exception:  # noqa: BLE001
        # Error técnico: se reencola. La quorum queue lo manda a saga.dlx tras 5 entregas.
        log.exception("failed to handle command; requeueing")
        await message.nack(requeue=True)
