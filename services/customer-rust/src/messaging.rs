//! Mensajería común: sobre JSON, consumo con ack manual y publicación con confirms.
//! Si se pierde la conexión el proceso termina y Docker lo reinicia (restart: unless-stopped).

use anyhow::{anyhow, Result};
use lapin::options::{BasicAckOptions, BasicNackOptions, BasicPublishOptions, ConfirmSelectOptions};
use lapin::{BasicProperties, Channel};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

pub const SOURCE: &str = "customer-service";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Envelope {
    pub message_id: String,
    pub saga_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    pub version: u32,
    pub occurred_at: String,
    pub source: String,
    pub payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Outgoing {
    pub exchange: String,
    pub routing_key: String,
    pub envelope: Envelope,
}

pub fn envelope(kind: &str, saga_id: Option<String>, payload: Value) -> Envelope {
    Envelope {
        message_id: Uuid::new_v4().to_string(),
        saga_id,
        kind: kind.to_string(),
        version: 1,
        occurred_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        source: SOURCE.to_string(),
        payload,
    }
}

/// Respuesta al orquestador (contracts/schemas/saga-reply.schema.json).
pub fn reply(cmd: &Envelope, kind: &str, order_id: &str, outcome: &str, reason: Option<String>) -> Outgoing {
    Outgoing {
        exchange: "saga.replies".into(),
        routing_key: "saga.reply".into(),
        envelope: envelope(kind, cmd.saga_id.clone(), json!({
            "order_id": order_id, "step": "customer", "outcome": outcome, "reason": reason, "data": {}
        })),
    }
}

pub struct Publisher {
    channel: Channel,
}

impl Publisher {
    pub async fn new(channel: Channel) -> Result<Self> {
        channel.confirm_select(ConfirmSelectOptions::default()).await?;
        Ok(Self { channel })
    }

    pub async fn publish(&self, messages: &[Outgoing]) -> Result<()> {
        for m in messages {
            let body = serde_json::to_vec(&m.envelope)?;
            let mut props = BasicProperties::default()
                .with_content_type("application/json".into())
                .with_delivery_mode(2)
                .with_message_id(m.envelope.message_id.clone().into())
                .with_type(m.envelope.kind.clone().into())
                .with_app_id(SOURCE.into());
            if let Some(saga) = &m.envelope.saga_id {
                props = props.with_correlation_id(saga.clone().into());
            }
            let confirm = self
                .channel
                .basic_publish(&m.exchange, &m.routing_key, BasicPublishOptions::default(), &body, props)
                .await?
                .await?;
            if !confirm.is_ack() {
                return Err(anyhow!("broker nacked {}", m.envelope.message_id));
            }
        }
        Ok(())
    }
}

/// Publica lo que devolvió el handler y solo entonces hace ack.
/// Ante un error técnico: nack con requeue (saga.dlx tras 5 entregas).
pub async fn finish(delivery: lapin::message::Delivery, publisher: &Publisher, result: Result<Vec<Outgoing>>) {
    let outcome = match result {
        Ok(out) => publisher.publish(&out).await,
        Err(e) => Err(e),
    };
    match outcome {
        Ok(()) => {
            let _ = delivery.ack(BasicAckOptions::default()).await;
        }
        Err(e) => {
            eprintln!("error handling message: {e:#}; requeueing");
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            let _ = delivery.nack(BasicNackOptions { requeue: true, multiple: false }).await;
        }
    }
}
