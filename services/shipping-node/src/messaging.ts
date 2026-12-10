// Mensajería común: sobre JSON, consumo con ack manual y publicación con confirms.
// Si se pierde la conexión el proceso termina y Docker lo reinicia (restart: unless-stopped).
import { randomUUID } from "node:crypto";
import amqp, { type ConfirmChannel, type ConsumeMessage } from "amqplib";

export const SOURCE = "shipping-service";

export interface Envelope<T = unknown> {
  message_id: string;
  saga_id: string | null;
  type: string;
  version: 1;
  occurred_at: string;
  source: string;
  payload: T;
}

export interface Outgoing {
  exchange: string;
  routing_key: string;
  envelope: Envelope;
}

export function envelope<T>(type: string, sagaId: string | null, payload: T): Envelope<T> {
  return {
    message_id: randomUUID(),
    saga_id: sagaId,
    type,
    version: 1,
    occurred_at: new Date().toISOString(),
    source: SOURCE,
    payload,
  };
}

/** Respuesta al orquestador (contracts/schemas/saga-reply.schema.json). */
export function reply(cmd: Envelope, type: string, orderId: string,
                      outcome: "succeeded" | "failed" | "compensated", reason: string | null = null,
                      data: Record<string, unknown> = {}): Outgoing {
  return {
    exchange: "saga.replies",
    routing_key: "saga.reply",
    envelope: envelope(type, cmd.saga_id, { order_id: orderId, step: "shipping", outcome, reason, data }),
  };
}

export function event(type: string, sagaId: string | null, payload: unknown): Outgoing {
  return { exchange: "domain.events", routing_key: type, envelope: envelope(type, sagaId, payload) };
}

export async function connect(url: string) {
  const conn = await amqp.connect(url, { clientProperties: { connection_name: SOURCE } });
  conn.on("close", () => {
    console.error("RabbitMQ connection closed; exiting so the container restarts");
    process.exit(1);
  });
  conn.on("error", (err) => console.error("RabbitMQ connection error", err));
  return conn;
}

async function publish(ch: ConfirmChannel, messages: Outgoing[]) {
  for (const m of messages) {
    ch.publish(m.exchange, m.routing_key, Buffer.from(JSON.stringify(m.envelope)), {
      contentType: "application/json",
      persistent: true,
      messageId: m.envelope.message_id,
      correlationId: m.envelope.saga_id ?? undefined,
      type: m.envelope.type,
      appId: SOURCE,
      timestamp: Math.floor(Date.now() / 1000),
    });
  }
  await ch.waitForConfirms();
}

/**
 * Consume la cola: handle devuelve los mensajes a publicar; se publican y luego se hace ack.
 * Ante un error técnico: nack con requeue (la quorum queue lo manda a saga.dlx tras 5 entregas).
 */
export async function consume(conn: amqp.ChannelModel, queue: string,
                              handle: (env: Envelope) => Promise<Outgoing[]>) {
  const pub = await conn.createConfirmChannel();
  const ch = await conn.createChannel();
  await ch.prefetch(10);
  await ch.consume(queue, async (msg: ConsumeMessage | null) => {
    if (!msg) return;
    let env: Envelope | undefined;
    try {
      env = JSON.parse(msg.content.toString("utf8")) as Envelope;
      await publish(pub, await handle(env));
      ch.ack(msg);
    } catch (err) {
      console.error(`error handling ${env?.message_id} (${env?.type}); requeueing`, err);
      setTimeout(() => ch.nack(msg, false, true), 500);
    }
  }, { noAck: false, consumerTag: `${SOURCE}-${randomUUID()}` });
}
