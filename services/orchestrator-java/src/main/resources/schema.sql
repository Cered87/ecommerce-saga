CREATE TABLE IF NOT EXISTS saga_instances (
    saga_id        uuid PRIMARY KEY,
    order_id       uuid        NOT NULL,
    status         text        NOT NULL,   -- RUNNING | COMPENSATING | COMPLETED | CANCELLED
    current_step   int         NOT NULL,   -- índice en SagaDefinition.STEPS
    snapshot       jsonb       NOT NULL,
    failure_reason text,
    attempts       int         NOT NULL DEFAULT 0,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS saga_active ON saga_instances (updated_at) WHERE status IN ('RUNNING', 'COMPENSATING');

CREATE TABLE IF NOT EXISTS saga_log (
    id         bigserial PRIMARY KEY,
    saga_id    uuid        NOT NULL,
    entry      text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
-- Campos estructurados para el frontend (seguimiento del pedido y monitor).
ALTER TABLE saga_log ADD COLUMN IF NOT EXISTS type   text;
ALTER TABLE saga_log ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE saga_log ADD COLUMN IF NOT EXISTS data   jsonb;

CREATE TABLE IF NOT EXISTS outbox (
    id           bigserial PRIMARY KEY,
    message_id   uuid        NOT NULL UNIQUE,
    exchange     text        NOT NULL,
    routing_key  text        NOT NULL,
    body         text        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_pending ON outbox (id) WHERE published_at IS NULL;

CREATE TABLE IF NOT EXISTS processed_messages (
    message_id   uuid PRIMARY KEY,
    processed_at timestamptz NOT NULL DEFAULT now()
);
