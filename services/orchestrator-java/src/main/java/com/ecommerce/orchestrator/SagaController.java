package com.ecommerce.orchestrator;

import java.util.Map;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Solo lectura: lista de Sagas para el monitor, y estado e historial de una Saga. */
@RestController
public class SagaController {
    private final SagaService sagas;

    public SagaController(SagaService sagas) {
        this.sagas = sagas;
    }

    @GetMapping("/sagas")
    public Map<String, Object> list(@RequestParam(required = false) String status,
                                    @RequestParam(required = false) String q,
                                    @RequestParam(defaultValue = "50") int limit) {
        return sagas.list(status, q, limit);
    }

    @GetMapping("/sagas/{sagaId}")
    public ResponseEntity<Map<String, Object>> get(@PathVariable UUID sagaId) {
        Map<String, Object> saga = sagas.describe(sagaId);
        return saga == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(saga);
    }
}
