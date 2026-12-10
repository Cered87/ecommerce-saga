"""Sobre común, outbox y consumidor de comandos.

Reglas del contrato (contracts/schemas/envelope.schema.json):
- JSON con message_id, saga_id, type, version, occurred_at, source, payload.
- Propiedades AMQP: content_type, message_id, correlation_id=saga_id, type, persistente.
- Los servicios no declaran colas: la topología viene de infra/rabbitmq/definitions.json.
"""
import asyncio
import json
import logging
import uuid
from datetime import datetime, timezone

import aio_pika
import asyncpg

log = logging.getLogger("order.messaging")
SOURCE = "order-service"


def envelope(type_: str, payload: dict, saga_id: str | None = None) -> dict:
    return {
        "message_id": str(uuid.uuid4()),
        "saga_id": saga_id,
        "type": type_,
        "version": 1,
        "occurred_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": SOURCE,
        "payload": payload,
    }


async def add_to_outbox(conn: asyncpg.Connection, exchange: str, routing_key: str, env: dict) -> None:
    """Se llama DENTRO de la transacción que cambia el pedido: o se guardan ambos o ninguno."""
    await conn.execute(
        "INSERT INTO outbox (message_id, exchange, routing_key, body) VALUES ($1, $2, $3, $4)",
        uuid.UUID(env["message_id"]), exchange, routing_key, json.dumps(env),
    )


async def outbox_relay(pool: asyncpg.Pool, channel: aio_pika.abc.AbstractChannel, stop: asyncio.Event) -> None:
    """Publica lo pendiente del outbox con publisher confirms y lo marca como enviado.

    Si el proceso muere entre publicar y marcar, el mensaje se publica dos veces:
    por eso los consumidores son idempotentes por message_id.
    """
    while not stop.is_set():
        try:
            async with pool.acquire() as conn, conn.transaction():
                rows = await conn.fetch(
                    """SELECT id, exchange, routing_key, body FROM outbox
                       WHERE published_at IS NULL ORDER BY id
                       LIMIT 50 FOR UPDATE SKIP LOCKED"""
                )
                for row in rows:
                    env = json.loads(row["body"])
                    exchange = await channel.get_exchange(row["exchange"], ensure=False)
                    await exchange.publish(
                        aio_pika.Message(
                            body=row["body"].encode(),
                            content_type="application/json",
                            message_id=env["message_id"],
                            correlation_id=env.get("saga_id"),
                            type=env["type"],
                            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                            timestamp=datetime.now(timezone.utc),
                            app_id=SOURCE,
                        ),
                        routing_key=row["routing_key"],
                        mandatory=True,
                    )
                    await conn.execute("UPDATE outbox SET published_at = now() WHERE id = $1", row["id"])
            if not rows:
                await asyncio.sleep(0.3)
        except Exception:  # noqa: BLE001 - el relay nunca debe morir
            log.exception("outbox relay error; retrying")
            await asyncio.sleep(2)


async def already_processed(conn: asyncpg.Connection, message_id: str) -> bool:
    """Registra el message_id. Devuelve True si ya se había procesado antes."""
    res = await conn.execute(
        "INSERT INTO processed_messages (message_id) VALUES ($1) ON CONFLICT DO NOTHING",
        uuid.UUID(message_id),
    )
    return res.endswith(" 0")
