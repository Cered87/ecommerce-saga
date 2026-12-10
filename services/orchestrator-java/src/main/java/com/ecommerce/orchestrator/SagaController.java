package com.ecommerce.orchestrator;

import java.util.Map;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

/** Solo lectura, para depurar: estado de una Saga y su historial de pasos. */
@RestController
public class SagaController {
    private final SagaService sagas;

    public SagaController(SagaService sagas) {
        this.sagas = sagas;
    }

    @GetMapping("/sagas/{sagaId}")
    public ResponseEntity<Map<String, Object>> get(@PathVariable UUID sagaId) {
        Map<String, Object> saga = sagas.describe(sagaId);
        return saga == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(saga);
    }
}
