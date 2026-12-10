package com.ecommerce.orchestrator;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Guarda mensajes salientes en la tabla outbox, dentro de la misma transacción
 * que cambia el estado de la Saga. OutboxRelay los publica después.
 *
 * El sobre es JSON plano (contracts/schemas/envelope.schema.json): no se usa la
 * serialización de Java ni el header __TypeId__, para que lo lea cualquier lenguaje.
 */
@Component
public class Outbox {
    public static final String SOURCE = "saga-orchestrator";

    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;

    public Outbox(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    public void add(String exchange, String routingKey, String type, UUID sagaId, Object payload) {
        UUID messageId = UUID.randomUUID();
        Map<String, Object> envelope = new LinkedHashMap<>();
        envelope.put("message_id", messageId.toString());
        envelope.put("saga_id", sagaId.toString());
        envelope.put("type", type);
        envelope.put("version", 1);
        envelope.put("occurred_at", Instant.now().toString());
        envelope.put("source", SOURCE);
        envelope.put("payload", payload);
        try {
            jdbc.update("INSERT INTO outbox (message_id, exchange, routing_key, body) VALUES (?, ?, ?, ?)",
                    messageId, exchange, routingKey, mapper.writeValueAsString(envelope));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    public void command(String type, UUID sagaId, Object payload) {
        add("saga.commands", type, type, sagaId, payload);
    }
}
