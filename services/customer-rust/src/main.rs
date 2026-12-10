//! Customer Service (Rust).
//!
//! Comandos:   customer.validate / customer.release (compensación).
//! Respuestas: customer.validated | customer.rejected | customer.released.
//!
//! Valida que el cliente exista y esté activo, y reserva crédito por el total del pedido.

mod messaging;

use std::sync::Arc;

use anyhow::{anyhow, Context, Result};
use deadpool_postgres::{Manager, Pool};
use futures_lite::StreamExt;
use lapin::options::{BasicConsumeOptions, BasicQosOptions};
use lapin::types::FieldTable;
use lapin::{Connection, ConnectionProperties};
use messaging::{reply, Envelope, Outgoing, Publisher, SOURCE};
use tokio_postgres::NoTls;
use uuid::Uuid;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS customers (
    id                text PRIMARY KEY,
    name              text    NOT NULL,
    email             text    NOT NULL,
    active            boolean NOT NULL,
    credit_limit_cents bigint NOT NULL,
    credit_used_cents  bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS credit_holds (
    order_id     uuid PRIMARY KEY,
    customer_id  text   NOT NULL,
    amount_cents bigint NOT NULL,
    status       text   NOT NULL,      -- HELD | REJECTED | RELEASED
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS processed_messages (
    message_id   uuid PRIMARY KEY,
    outgoing     jsonb NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO customers (id, name, email, active, credit_limit_cents) VALUES
    ('c-1001', 'Ana Pérez',  'ana@example.com',   true,  500000),
    ('c-1002', 'Luis Gómez', 'luis@example.com',  true,   20000),
    ('c-1003', 'Marta Ruiz', 'marta@example.com', false, 500000)
ON CONFLICT DO NOTHING;
"#;

#[tokio::main]
async fn main() -> Result<()> {
    let pool = pg_pool()?;
    {
        // Advisory lock en la misma conexión: evita migraciones simultáneas entre réplicas.
        let client = pool.get().await?;
        client.batch_execute("SELECT pg_advisory_lock(45)").await?;
        let migrated = client.batch_execute(SCHEMA).await;
        client.batch_execute("SELECT pg_advisory_unlock(45)").await?;
        migrated.context("migration")?;
    }

    let url = std::env::var("AMQP_URL").unwrap_or_else(|_| "amqp://saga:saga@localhost:5672/ecommerce".into());
    let conn = Connection::connect(&url, ConnectionProperties::default().with_connection_name(SOURCE.into())).await?;
    let publisher = Arc::new(Publisher::new(conn.create_channel().await?).await?);
    let channel = conn.create_channel().await?;
    channel.basic_qos(10, BasicQosOptions::default()).await?;
    let mut consumer = channel
        .basic_consume(
            "customer.commands",
            &format!("{SOURCE}-{}", Uuid::new_v4()),
            BasicConsumeOptions::default(),
            FieldTable::default(),
        )
        .await?;
    println!("customer-service ready");

    while let Some(delivery) = consumer.next().await {
        let delivery = delivery?;
        let (pool, publisher) = (pool.clone(), publisher.clone());
        tokio::spawn(async move {
            let result = match serde_json::from_slice::<Envelope>(&delivery.data) {
                Ok(cmd) => handle(&pool, cmd).await,
                Err(e) => Err(e.into()),
            };
            messaging::finish(delivery, &publisher, result).await;
        });
    }
    Err(anyhow!("consumer stream ended (connection lost)"))
}

fn pg_pool() -> Result<Pool> {
    let mut cfg = tokio_postgres::Config::new();
    let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_string());
    cfg.host(&env("PGHOST", "localhost"))
        .user(&env("PGUSER", "saga"))
        .password(env("PGPASSWORD", "saga"))
        .dbname(&env("PGDATABASE", "customers"));
    Ok(Pool::builder(Manager::new(cfg, NoTls)).max_size(10).build()?)
}

/// Idempotente: si el message_id ya se procesó, devuelve la misma respuesta guardada.
async fn handle(pool: &Pool, cmd: Envelope) -> Result<Vec<Outgoing>> {
    let message_id: Uuid = cmd.message_id.parse()?;
    let order_id_str = cmd.payload["order_id"].as_str().ok_or_else(|| anyhow!("missing order_id"))?.to_string();
    let order_id: Uuid = order_id_str.parse()?;

    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    // Serializa los mensajes del mismo pedido (p. ej. validate y release casi simultáneos).
    tx.execute("SELECT pg_advisory_xact_lock(hashtext($1))", &[&order_id_str]).await?;

    if let Some(row) = tx.query_opt("SELECT outgoing FROM processed_messages WHERE message_id = $1", &[&message_id]).await? {
        println!("duplicate {message_id}: resending stored reply");
        return Ok(serde_json::from_value(row.get(0))?);
    }

    let out = match cmd.kind.as_str() {
        "customer.validate" => validate(&tx, &cmd, order_id, &order_id_str).await?,
        "customer.release" => release(&tx, &cmd, order_id, &order_id_str).await?,
        other => return Err(anyhow!("unknown command {other}")),
    };

    tx.execute(
        "INSERT INTO processed_messages (message_id, outgoing) VALUES ($1, $2)",
        &[&message_id, &serde_json::to_value(&out)?],
    )
    .await?;
    tx.commit().await?;
    Ok(out)
}

async fn validate(tx: &deadpool_postgres::Transaction<'_>, cmd: &Envelope, order_id: Uuid, oid: &str) -> Result<Vec<Outgoing>> {
    let customer_id = cmd.payload["customer_id"].as_str().unwrap_or_default().to_string();
    let amount = cmd.payload["total_cents"].as_i64().unwrap_or(0);
    let ok = || Ok(vec![reply(cmd, "customer.validated", oid, "succeeded", None)]);
    let rejected = |reason: String| {
        println!("order {oid}: customer rejected: {reason}");
        Ok(vec![reply(cmd, "customer.rejected", oid, "failed", Some(reason))])
    };

    if let Some(hold) = tx.query_opt("SELECT status FROM credit_holds WHERE order_id = $1 FOR UPDATE", &[&order_id]).await? {
        let status: String = hold.get(0);
        return match status.as_str() {
            "HELD" => ok(),
            "RELEASED" => rejected("el pedido ya fue compensado".into()),
            _ => rejected("cliente rechazado".into()),
        };
    }

    let Some(customer) = tx
        .query_opt(
            "SELECT active, credit_limit_cents - credit_used_cents FROM customers WHERE id = $1 FOR UPDATE",
            &[&customer_id],
        )
        .await?
    else {
        return rejected(format!("el cliente {customer_id} no existe"));
    };
    let (active, available): (bool, i64) = (customer.get(0), customer.get(1));

    let reason = if !active {
        Some("cliente inactivo".to_string())
    } else if available < amount {
        Some(format!("crédito insuficiente (disponible {available}, requerido {amount})"))
    } else {
        None
    };
    let status = if reason.is_some() { "REJECTED" } else { "HELD" };
    tx.execute(
        "INSERT INTO credit_holds (order_id, customer_id, amount_cents, status) VALUES ($1, $2, $3, $4)",
        &[&order_id, &customer_id, &amount, &status],
    )
    .await?;
    if let Some(reason) = reason {
        return rejected(reason);
    }
    tx.execute("UPDATE customers SET credit_used_cents = credit_used_cents + $2 WHERE id = $1", &[&customer_id, &amount])
        .await?;
    println!("order {oid}: credit held {amount} for {customer_id}");
    ok()
}

async fn release(tx: &deadpool_postgres::Transaction<'_>, cmd: &Envelope, order_id: Uuid, oid: &str) -> Result<Vec<Outgoing>> {
    let out = vec![reply(cmd, "customer.released", oid, "compensated", None)];
    let hold = tx
        .query_opt("SELECT customer_id, amount_cents, status FROM credit_holds WHERE order_id = $1 FOR UPDATE", &[&order_id])
        .await?;
    match hold {
        None => {
            // Nunca se reservó: se deja la marca para rechazar una validación que llegue tarde.
            let customer_id = cmd.payload["customer_id"].as_str().unwrap_or_default();
            tx.execute(
                "INSERT INTO credit_holds (order_id, customer_id, amount_cents, status) VALUES ($1, $2, 0, 'RELEASED')",
                &[&order_id, &customer_id],
            )
            .await?;
        }
        Some(row) if row.get::<_, String>(2) == "HELD" => {
            let (customer_id, amount): (String, i64) = (row.get(0), row.get(1));
            tx.execute("UPDATE customers SET credit_used_cents = credit_used_cents - $2 WHERE id = $1", &[&customer_id, &amount])
                .await?;
            tx.execute("UPDATE credit_holds SET status = 'RELEASED', updated_at = now() WHERE order_id = $1", &[&order_id])
                .await?;
            println!("order {oid}: credit released {amount} for {customer_id}");
        }
        Some(_) => {}
    }
    Ok(out)
}
