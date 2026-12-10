// Shipping Service (Node.js · TypeScript).
//
// Comandos:   shipping.create / shipping.cancel (compensación).
// Respuestas: shipping.scheduled | shipping.failed | shipping.cancelled.
// Eventos:    shipping.scheduled en domain.events (lo escucha Notification).
import { randomBytes } from "node:crypto";
import pg from "pg";
import { connect, consume, event, reply, type Envelope, type Outgoing } from "./messaging.js";

interface OrderSnapshot {
  order_id: string;
  customer_id: string;
  shipping_address: { line1: string; city: string; country: string };
}

// Simulación de transportistas por país. En producción: llamada a la API del transportista.
const CARRIERS: Record<string, string> = {
  CL: "Chilexpress", AR: "Andreani", MX: "Estafeta", CO: "Servientrega",
  PE: "Olva Courier", ES: "Correos Express", US: "UPS",
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shipments (
    order_id        uuid PRIMARY KEY,
    status          text NOT NULL,       -- SCHEDULED | REJECTED | CANCELLED
    carrier         text,
    tracking_number text,
    country         text,
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS processed_messages (
    message_id   uuid PRIMARY KEY,
    outgoing     jsonb NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT now()
);`;

const db = new pg.Pool(); // lee PGHOST, PGUSER, PGPASSWORD, PGDATABASE

async function handle(cmd: Envelope): Promise<Outgoing[]> {
  const snap = cmd.payload as OrderSnapshot;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Serializa los mensajes del mismo pedido (p. ej. create y cancel casi simultáneos).
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [snap.order_id]);
    const stored = await client.query("SELECT outgoing FROM processed_messages WHERE message_id = $1", [cmd.message_id]);
    if (stored.rowCount) {
      await client.query("ROLLBACK");
      console.log(`duplicate ${cmd.message_id}: resending stored reply`);
      return stored.rows[0].outgoing as Outgoing[];
    }

    let out: Outgoing[];
    if (cmd.type === "shipping.create") out = await create(client, cmd, snap);
    else if (cmd.type === "shipping.cancel") out = await cancel(client, cmd, snap);
    else throw new Error(`unknown command ${cmd.type}`);

    await client.query("INSERT INTO processed_messages (message_id, outgoing) VALUES ($1, $2)",
      [cmd.message_id, JSON.stringify(out)]);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function create(client: pg.PoolClient, cmd: Envelope, snap: OrderSnapshot): Promise<Outgoing[]> {
  const existing = await client.query("SELECT status, carrier, tracking_number FROM shipments WHERE order_id = $1 FOR UPDATE",
    [snap.order_id]);
  if (existing.rowCount) {
    const s = existing.rows[0];
    if (s.status === "SCHEDULED")
      return [reply(cmd, "shipping.scheduled", snap.order_id, "succeeded", null,
        { carrier: s.carrier, tracking_number: s.tracking_number })];
    return [reply(cmd, "shipping.failed", snap.order_id, "failed",
      s.status === "CANCELLED" ? "el pedido ya fue compensado" : "envío rechazado")];
  }

  const country = snap.shipping_address.country;
  const carrier = CARRIERS[country];
  if (!carrier) {
    await client.query("INSERT INTO shipments (order_id, status, country) VALUES ($1, 'REJECTED', $2)",
      [snap.order_id, country]);
    const reason = `no hacemos envíos a ${country}`;
    console.log(`order ${snap.order_id}: ${reason}`);
    return [reply(cmd, "shipping.failed", snap.order_id, "failed", reason)];
  }

  const tracking = `TRK-${randomBytes(5).toString("hex").toUpperCase()}`;
  await client.query(
    "INSERT INTO shipments (order_id, status, carrier, tracking_number, country) VALUES ($1, 'SCHEDULED', $2, $3, $4)",
    [snap.order_id, carrier, tracking, country]);
  console.log(`order ${snap.order_id}: shipment ${tracking} with ${carrier}`);
  return [
    reply(cmd, "shipping.scheduled", snap.order_id, "succeeded", null, { carrier, tracking_number: tracking }),
    event("shipping.scheduled", cmd.saga_id, {
      order_id: snap.order_id, customer_id: snap.customer_id, carrier, tracking_number: tracking,
    }),
  ];
}

async function cancel(client: pg.PoolClient, cmd: Envelope, snap: OrderSnapshot): Promise<Outgoing[]> {
  // Si no existe, se deja una marca CANCELLED para rechazar un create que llegue tarde.
  await client.query(
    `INSERT INTO shipments (order_id, status) VALUES ($1, 'CANCELLED')
     ON CONFLICT (order_id) DO UPDATE SET status = 'CANCELLED', updated_at = now()
     WHERE shipments.status = 'SCHEDULED'`,
    [snap.order_id]);
  console.log(`order ${snap.order_id}: shipment cancelled`);
  return [reply(cmd, "shipping.cancelled", snap.order_id, "compensated")];
}

async function main() {
  // Un advisory lock en la MISMA conexión evita migraciones simultáneas entre réplicas.
  const migration = await db.connect();
  try {
    await migration.query("SELECT pg_advisory_lock(43)");
    await migration.query(SCHEMA);
  } finally {
    await migration.query("SELECT pg_advisory_unlock(43)");
    migration.release();
  }
  const conn = await connect(process.env.AMQP_URL ?? "amqp://saga:saga@localhost:5672/ecommerce");
  await consume(conn, "shipping.commands", handle);
  console.log("shipping-service ready");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
