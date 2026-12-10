package com.ecommerce.orchestrator;

import java.util.List;

/**
 * Pasos de la Saga de compra, en orden. Las compensaciones se ejecutan en orden inverso.
 * Ver la tabla de comandos y respuestas en contracts/asyncapi.yaml.
 */
public final class SagaDefinition {

    public record Step(String name, String command, String compensation) {}

    public static final List<Step> STEPS = List.of(
            new Step("customer", "customer.validate", "customer.release"),
            new Step("inventory", "inventory.reserve", "inventory.release"),
            new Step("payment", "payment.process", "payment.refund"),
            new Step("shipping", "shipping.create", "shipping.cancel"));

    public static int indexOf(String stepName) {
        for (int i = 0; i < STEPS.size(); i++) {
            if (STEPS.get(i).name().equals(stepName)) return i;
        }
        throw new IllegalArgumentException("unknown step: " + stepName);
    }

    private SagaDefinition() {}
}
