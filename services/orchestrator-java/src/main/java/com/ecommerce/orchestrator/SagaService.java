package com.ecommerce.orchestrator;

import static com.ecommerce.orchestrator.SagaDefinition.STEPS;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Máquina de estados de la Saga.
 *
 *   RUNNING ──(último paso ok)──────────────────────────▶ COMPLETED   (order.confirm)
 *      │
 *      └─(paso falla o no responde)─▶ COMPENSATING ─(todo compensado)─▶ CANCELLED (order.cancel)
 *                                          │
 *                                          └─(compensación no responde 10 veces)─▶ STUCK
 *                                                (se retoma si la respuesta llega después)
 *
 * Cada cambio de estado y los comandos que genera se guardan en la misma transacción
 * (outbox). Cada mensaje entrante se procesa una sola vez (processed_messages).
 */
@Service
public class SagaService {
    private static final Logger log = LoggerFactory.getLogger(SagaService.class);
    private static final int MAX_COMPENSATION_ATTEMPTS = 10;

    private final JdbcTemplate jdbc;
    private final Outbox outbox;
    private final ObjectMapper mapper;

    public SagaService(JdbcTemplate jdbc, Outbox outbox, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.outbox = outbox;
        this.mapper = mapper;
    }

    record Saga(UUID sagaId, UUID orderId, String status, int currentStep, JsonNode snapshot, int attempts) {}

    // ---------------------------------------------------------------- order.created
    @Transactional
    public void start(JsonNode envelope) throws Exception {
        if (alreadyProcessed(envelope)) return;
        JsonNode snapshot = envelope.get("payload");
        UUID orderId = UUID.fromString(snapshot.get("order_id").asText());
        UUID sagaId = envelope.hasNonNull("saga_id") ? UUID.fromString(envelope.get("saga_id").asText()) : orderId;

        int inserted = jdbc.update("""
                INSERT INTO saga_instances (saga_id, order_id, status, current_step, snapshot)
                VALUES (?, ?, 'RUNNING', 0, ?::jsonb) ON CONFLICT DO NOTHING""",
                sagaId, orderId, mapper.writeValueAsString(snapshot));
        if (inserted == 0) return;

        trace(sagaId, "saga.started", "saga iniciada para el pedido " + orderId, null, null);
        sendStepCommand(sagaId, 0, snapshot);
    }

    // ---------------------------------------------------------------- saga.reply
    @Transactional
    public void onReply(JsonNode envelope) {
        if (alreadyProcessed(envelope)) return;
        UUID sagaId = UUID.fromString(envelope.get("saga_id").asText());
        JsonNode reply = envelope.get("payload");
        String outcome = reply.get("outcome").asText();
        int step = SagaDefinition.indexOf(reply.get("step").asText());
        String reason = reply.hasNonNull("reason") ? reply.get("reason").asText() : null;

        Saga saga = lock(sagaId);
        if (saga == null) {
            log.warn("reply for unknown saga {}", sagaId);
            return;
        }
        String replyType = envelope.get("type").asText();
        trace(sagaId, replyType, replyType + (reason != null ? " (" + reason + ")" : ""), reason, reply.get("data"));

        boolean isCurrent = step == saga.currentStep();
        switch (saga.status() + ":" + outcome) {
            case "RUNNING:succeeded" -> {
                if (!isCurrent) break;
                if (step == STEPS.size() - 1) {
                    update(saga, "COMPLETED", step, null, 0);
                    outbox.command("order.confirm", sagaId, Map.of("order_id", saga.orderId().toString()));
                    trace(sagaId, "saga.completed", "saga completada", null, null);
                } else {
                    update(saga, "RUNNING", step + 1, null, 0);
                    sendStepCommand(sagaId, step + 1, saga.snapshot());
                }
            }
            case "RUNNING:failed" -> {
                if (!isCurrent) break;
                // El paso que falló no hizo nada: se compensa desde el anterior.
                compensateFrom(saga, step - 1, reason);
            }
            // STUCK: la compensación no respondía, pero si la respuesta llega, se retoma.
            case "COMPENSATING:compensated", "STUCK:compensated" -> {
                if (!isCurrent) break;
                compensateFrom(saga, step - 1, null);
            }
            default -> log.info("saga {} ignores late {} for step {} in status {}",
                    sagaId, outcome, STEPS.get(step).name(), saga.status());
        }
    }

    // ---------------------------------------------------------------- timeouts
    /** Devuelve cuántas Sagas vencidas se procesaron. */
    @Transactional
    public int handleTimeouts(Duration timeout) {
        List<UUID> expired = jdbc.queryForList("""
                SELECT saga_id FROM saga_instances
                WHERE status IN ('RUNNING', 'COMPENSATING')
                  AND updated_at < now() - (? * interval '1 second')
                ORDER BY updated_at LIMIT 20 FOR UPDATE SKIP LOCKED""",
                UUID.class, timeout.toSeconds());
        for (UUID sagaId : expired) {
            Saga saga = lock(sagaId);
            String stepName = STEPS.get(saga.currentStep()).name();
            if (saga.status().equals("RUNNING")) {
                // No sabemos si el paso se ejecutó: se compensa también ese paso.
                // Los participantes responden "compensated" aunque no tengan nada que deshacer.
                trace(sagaId, "saga.timeout", "timeout esperando " + stepName, null, Map.of("step", stepName));
                compensateFrom(saga, saga.currentStep(), "timeout en el paso " + stepName);
            } else if (saga.attempts() + 1 >= MAX_COMPENSATION_ATTEMPTS) {
                update(saga, "STUCK", saga.currentStep(), null, saga.attempts() + 1);
                trace(sagaId, "saga.stuck", "compensación de " + stepName + " sin respuesta: requiere intervención manual", null, Map.of("step", stepName));
                log.error("saga {} STUCK compensating {}", sagaId, stepName);
            } else {
                update(saga, "COMPENSATING", saga.currentStep(), null, saga.attempts() + 1);
                trace(sagaId, "saga.compensation_retry", "reintento de compensación de " + stepName, null, Map.of("step", stepName));
                outbox.command(STEPS.get(saga.currentStep()).compensation(), sagaId, saga.snapshot());
            }
        }
        return expired.size();
    }

    // ---------------------------------------------------------------- consultas
    public Map<String, Object> describe(UUID sagaId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT saga_id, order_id, status, current_step, failure_reason, created_at, updated_at "
                        + "FROM saga_instances WHERE saga_id = ?", sagaId);
        if (rows.isEmpty()) return null;
        Map<String, Object> out = new LinkedHashMap<>(rows.get(0));
        out.put("current_step", STEPS.get((Integer) out.get("current_step")).name());
        List<Map<String, Object>> entries = jdbc.queryForList(
                "SELECT created_at, type, entry, reason, data::text AS data FROM saga_log WHERE saga_id = ? ORDER BY id",
                sagaId);
        for (Map<String, Object> e : entries) {
            Object data = e.get("data");
            try {
                e.put("data", data == null ? null : mapper.readTree((String) data));
            } catch (Exception ex) {
                throw new IllegalStateException(ex);
            }
        }
        out.put("log", entries);
        return out;
    }

    /** Lista para el monitor: las más recientes primero, con conteos por estado. */
    public Map<String, Object> list(String status, String query, int limit) {
        String q = query == null || query.isBlank() ? null : "%" + query.trim() + "%";
        List<Map<String, Object>> items = jdbc.queryForList("""
                SELECT saga_id, order_id, status, current_step, failure_reason,
                       snapshot->>'customer_id' AS customer_id,
                       (snapshot->>'total_cents')::bigint AS total_cents,
                       snapshot->>'currency' AS currency,
                       created_at, updated_at
                FROM saga_instances
                WHERE (?::text IS NULL OR status = ?)
                  AND (?::text IS NULL OR saga_id::text ILIKE ? OR snapshot->>'customer_id' ILIKE ?)
                ORDER BY created_at DESC
                LIMIT ?""",
                status, status, q, q, q, Math.max(1, Math.min(limit, 200)));
        for (Map<String, Object> item : items) {
            item.put("current_step", STEPS.get((Integer) item.get("current_step")).name());
        }
        Map<String, Object> counts = new LinkedHashMap<>();
        for (String s : List.of("RUNNING", "COMPENSATING", "STUCK", "COMPLETED", "CANCELLED")) counts.put(s, 0L);
        jdbc.queryForList("SELECT status, count(*) AS n FROM saga_instances GROUP BY status")
                .forEach(r -> counts.put((String) r.get("status"), r.get("n")));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("counts", counts);
        out.put("items", items);
        return out;
    }

    // ---------------------------------------------------------------- helpers
    /** Compensa el paso {@code step}, o cancela el pedido si ya no quedan pasos que compensar. */
    private void compensateFrom(Saga saga, int step, String reason) {
        if (step < 0) {
            String finalReason = reason != null ? reason : failureReason(saga.sagaId());
            update(saga, "CANCELLED", 0, finalReason, 0);
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("order_id", saga.orderId().toString());
            payload.put("reason", finalReason);
            outbox.command("order.cancel", saga.sagaId(), payload);
            trace(saga.sagaId(), "saga.cancelled", "saga cancelada", null, null);
            return;
        }
        update(saga, "COMPENSATING", step, reason, 0);
        outbox.command(STEPS.get(step).compensation(), saga.sagaId(), saga.snapshot());
    }

    private void sendStepCommand(UUID sagaId, int step, JsonNode snapshot) {
        outbox.command(STEPS.get(step).command(), sagaId, snapshot);
    }

    private Saga lock(UUID sagaId) {
        List<Saga> rows = jdbc.query("""
                SELECT saga_id, order_id, status, current_step, snapshot, attempts
                FROM saga_instances WHERE saga_id = ? FOR UPDATE""",
                (rs, i) -> {
                    try {
                        return new Saga(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class), rs.getString(3),
                                rs.getInt(4), mapper.readTree(rs.getString(5)), rs.getInt(6));
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                }, sagaId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private void update(Saga saga, String status, int step, String reason, int attempts) {
        jdbc.update("""
                UPDATE saga_instances
                SET status = ?, current_step = ?, failure_reason = COALESCE(?, failure_reason),
                    attempts = ?, updated_at = now()
                WHERE saga_id = ?""", status, step, reason, attempts, saga.sagaId());
    }

    private String failureReason(UUID sagaId) {
        return jdbc.queryForObject("SELECT failure_reason FROM saga_instances WHERE saga_id = ?", String.class, sagaId);
    }

    private boolean alreadyProcessed(JsonNode envelope) {
        UUID messageId = UUID.fromString(envelope.get("message_id").asText());
        int inserted = jdbc.update(
                "INSERT INTO processed_messages (message_id) VALUES (?) ON CONFLICT DO NOTHING", messageId);
        if (inserted == 0) log.info("duplicate message {} ignored", messageId);
        return inserted == 0;
    }

    /**
     * Historial de la Saga. {@code type} es el tipo de mensaje (customer.validated…) o un evento del
     * orquestador (saga.started, saga.timeout…); {@code data} guarda datos del paso, p. ej. el tracking.
     */
    private void trace(UUID sagaId, String type, String entry, String reason, Object data) {
        log.info("saga {}: {}", sagaId, entry);
        String json = null;
        if (data != null && !(data instanceof JsonNode node && (node.isNull() || node.isEmpty()))) {
            try {
                json = mapper.writeValueAsString(data);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }
        jdbc.update("INSERT INTO saga_log (saga_id, type, entry, reason, data) VALUES (?, ?, ?, ?, ?::jsonb)",
                sagaId, type, entry, reason, json);
    }
}
