package com.ecommerce.orchestrator;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Consumidores. Las colas ya existen (infra/rabbitmq/definitions.json): aquí no se declara nada.
 * Ack automático al terminar sin error; si hay excepción, el mensaje se reencola y la
 * quorum queue lo manda a saga.dlx después de 5 entregas.
 */
@Component
public class SagaListeners {
    private static final Logger log = LoggerFactory.getLogger(SagaListeners.class);

    private final SagaService sagas;
    private final ObjectMapper mapper;
    private final Duration stepTimeout;

    public SagaListeners(SagaService sagas, ObjectMapper mapper, @Value("${saga.step-timeout}") Duration stepTimeout) {
        this.sagas = sagas;
        this.mapper = mapper;
        this.stepTimeout = stepTimeout;
    }

    @RabbitListener(queues = "orchestrator.events")
    public void onDomainEvent(Message message) throws Exception {
        JsonNode envelope = mapper.readTree(message.getBody());
        if ("order.created".equals(envelope.get("type").asText())) {
            sagas.start(envelope);
        }
    }

    @RabbitListener(queues = "orchestrator.replies")
    public void onReply(Message message) throws Exception {
        sagas.onReply(mapper.readTree(message.getBody()));
    }

    @Scheduled(fixedDelay = 5_000)
    public void checkTimeouts() {
        int n = sagas.handleTimeouts(stepTimeout);
        if (n > 0) log.warn("{} saga(s) timed out", n);
    }
}
