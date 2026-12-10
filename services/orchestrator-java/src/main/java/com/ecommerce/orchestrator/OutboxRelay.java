package com.ecommerce.orchestrator;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/** Publica el outbox con publisher confirms. Si falla, la transacción se revierte y se reintenta. */
@Component
public class OutboxRelay {
    private static final Logger log = LoggerFactory.getLogger(OutboxRelay.class);

    private final JdbcTemplate jdbc;
    private final RabbitTemplate rabbit;
    private final ObjectMapper mapper;

    public OutboxRelay(JdbcTemplate jdbc, RabbitTemplate rabbit, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.rabbit = rabbit;
        this.mapper = mapper;
    }

    @Scheduled(fixedDelay = 200)
    @Transactional
    public void publishPending() throws Exception {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT id, exchange, routing_key, body FROM outbox
                WHERE published_at IS NULL ORDER BY id
                LIMIT 50 FOR UPDATE SKIP LOCKED""");
        if (rows.isEmpty()) return;

        rabbit.invoke(ops -> {
            for (Map<String, Object> row : rows) {
                ops.send((String) row.get("exchange"), (String) row.get("routing_key"), toMessage((String) row.get("body")));
            }
            ops.waitForConfirmsOrDie(5_000);
            return null;
        });
        for (Map<String, Object> row : rows) {
            jdbc.update("UPDATE outbox SET published_at = now() WHERE id = ?", row.get("id"));
        }
        log.debug("published {} messages", rows.size());
    }

    private Message toMessage(String body) {
        try {
            JsonNode env = mapper.readTree(body);
            MessageProperties props = new MessageProperties();
            props.setContentType(MessageProperties.CONTENT_TYPE_JSON);
            props.setContentEncoding("utf-8");
            props.setMessageId(env.get("message_id").asText());
            props.setCorrelationId(env.get("saga_id").asText());
            props.setType(env.get("type").asText());
            props.setAppId(Outbox.SOURCE);
            props.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
            return new Message(body.getBytes(StandardCharsets.UTF_8), props);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
