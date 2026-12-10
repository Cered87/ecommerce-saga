"""Audit Service (Python · pika).

Guarda TODOS los mensajes del sistema (eventos de negocio, comandos y respuestas de la
Saga) en un event store de solo inserción. Sirve para trazabilidad y analítica:

    SELECT occurred_at, type, source FROM event_store WHERE saga_id = '<id>' ORDER BY occurred_at;

No participa en la Saga: nadie espera su respuesta.
"""
import json
import logging
import os

import pika
import psycopg
from psycopg.types.json import Jsonb

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s audit %(message)s")
log = logging.getLogger()
logging.getLogger("pika").setLevel(logging.WARNING)

SCHEMA = """
CREATE TABLE IF NOT EXISTS event_store (
    message_id   uuid PRIMARY KEY,           -- idempotencia: un duplicado no se guarda dos veces
    type         text        NOT NULL,
    saga_id      uuid,
    source       text,
    exchange     text        NOT NULL,
    routing_key  text        NOT NULL,
    payload      jsonb       NOT NULL,
    occurred_at  timestamptz NOT NULL,
    received_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS event_store_saga ON event_store (saga_id, occurred_at);
CREATE INDEX IF NOT EXISTS event_store_type ON event_store (type, occurred_at);
"""


def main() -> None:
    db = psycopg.connect(autocommit=True)  # lee PGHOST, PGUSER, PGPASSWORD, PGDATABASE
    db.execute(SCHEMA)

    params = pika.URLParameters(os.getenv("AMQP_URL", "amqp://saga:saga@localhost:5672/ecommerce"))
    params.client_properties = {"connection_name": "audit-service"}
    connection = pika.BlockingConnection(params)
    channel = connection.channel()
    channel.basic_qos(prefetch_count=50)

    def on_message(ch, method, _props, body: bytes) -> None:
        try:
            env = json.loads(body)
            db.execute(
                """INSERT INTO event_store
                   (message_id, type, saga_id, source, exchange, routing_key, payload, occurred_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING""",
                (env["message_id"], env["type"], env.get("saga_id"), env.get("source"),
                 method.exchange, method.routing_key, Jsonb(env["payload"]), env["occurred_at"]),
            )
            ch.basic_ack(method.delivery_tag)
        except Exception:  # noqa: BLE001
            # Error técnico: se reencola; tras 5 entregas va a saga.dlx.
            log.exception("failed to store message; requeueing")
            ch.basic_nack(method.delivery_tag, requeue=True)

    channel.basic_consume("audit.events", on_message)
    log.info("audit-service ready")
    try:
        channel.start_consuming()
    finally:
        connection.close()  # si se cae la conexión, el proceso termina y Docker lo reinicia


if __name__ == "__main__":
    main()
