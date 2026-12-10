# E-commerce con Saga sobre RabbitMQ

Sistema distribuido de pedidos con el patrón **Saga orquestada**. Cada servicio está escrito en un lenguaje distinto, tiene su propia base de datos y se comunica con los demás solo por RabbitMQ.

## Servicios

| Servicio | Lenguaje | Librería AMQP | Rol | Cola que consume |
|---|---|---|---|---|
| Saga Orchestrator | Java 21 · Spring Boot | Spring AMQP | Coordina la Saga y sus compensaciones | `orchestrator.events`, `orchestrator.replies` |
| Order | Python · FastAPI | aio-pika | API de pedidos, publica `order.created` | `order.commands` |
| Customer | Rust | lapin | Valida al cliente y reserva crédito | `customer.commands` |
| Inventory | Go | amqp091-go | Reserva stock (2 réplicas) | `inventory.commands` |
| Payment | C# · .NET 8 | RabbitMQ.Client 7 | Cobra y reembolsa (pasarela simulada) | `payment.commands` |
| Shipping | Node.js · TypeScript | amqplib | Crea el envío | `shipping.commands` |
| Catalog | PHP | php-amqplib | API de productos con copia del stock | `catalog.events` |
| Notification | Elixir · Broadway | broadway_rabbitmq | Avisa al cliente | `notification.events` |
| Audit | Python | pika | Guarda todos los mensajes (event store) | `audit.events` |
| Frontend | Angular 22 · nginx | — | Tienda y monitor de operación | — |
| API Gateway | Traefik | — | `/orders` → Order, `/products` → Catalog, `/sagas` → Orchestrator, `/` → Frontend | — |

## Cómo levantarlo

```bash
docker compose up --build
```

| Qué | Dónde |
|---|---|
| Tienda | http://localhost:8000 |
| Monitor de sagas y colas | http://localhost:8000/admin |
| API (gateway) | http://localhost:8000/orders, `/products`, `/sagas` |
| Orquestador (depuración) | http://localhost:8080/sagas/{order_id} |
| RabbitMQ Management | http://localhost:15672 (usuario `saga` / `saga`, vhost `ecommerce`) |
| Prometheus / Grafana | http://localhost:9090 · http://localhost:3000 |
| Postgres | `localhost:5432` (usuario `saga` / `saga`, una base de datos por servicio) |

Crear un pedido:

```bash
curl -X POST localhost:8000/orders -H 'content-type: application/json' -d '{
  "customer_id": "c-1001",
  "items": [{"sku": "TEC-001", "qty": 2, "unit_price_cents": 4599}],
  "payment_token": "tok_ok",
  "shipping_address": {"line1": "Av. Siempre Viva 742", "city": "Santiago", "country": "CL"}
}'
curl localhost:8000/orders/<order_id>       # pending → confirmed | cancelled
curl localhost:8080/sagas/<order_id>        # paso a paso de la Saga
curl 'localhost:8000/sagas?status=STUCK'    # listado con conteos por estado
```

## Frontend

`frontend/` es una aplicación Angular 22 (componentes standalone, signals, sin zone.js) con dos partes:

- **Tienda** (`/`): catálogo con stock en vivo, carrito, checkout y seguimiento del pedido. El seguimiento consulta el pedido y su saga cada segundo y explica cada paso en lenguaje de cliente, incluidas las compensaciones (stock liberado, pago reembolsado). El checkout trae un **modo demostración** para elegir el cliente y el resultado del pago (aprobado, rechazado, fondos insuficientes, sin respuesta) y un país sin cobertura (Brasil), así se pueden provocar los distintos caminos de la Saga.
- **Operación** (`/admin`): monitor de sagas con filtros, conteos por estado, el detalle de cada saga (pasos, compensaciones e historial) y el estado de las colas de RabbitMQ, incluida `saga.dead-letters`.

El frontend no guarda nada en el servidor fuera de la API: el carrito, el cliente elegido y la lista de "Mis pedidos" viven en `localStorage`.

Desarrollo:

```bash
cd frontend
npm install
npx ng serve                                   # usa el gateway en :8000 (proxy.conf.json)
npx ng serve --proxy-config proxy.local.json   # servicios corriendo fuera de Docker (8001, 8002, 8080, 15672)
npx ng test                                    # vitest
```

> El gateway expone `/rabbitmq/api/queues` con las credenciales de desarrollo para que el monitor lea las colas. No lo uses así en producción.

## Prueba de punta a punta

Con todo levantado:

```bash
./scripts/e2e.sh
```

| Escenario | Cómo se provoca | Resultado esperado |
|---|---|---|
| Compra exitosa | `c-1001`, `tok_ok`, país `CL` | `confirmed` |
| Pago rechazado | `payment_token: tok_declined` | `cancelled`: libera stock y crédito |
| Sin stock | SKU `CAB-004` (stock 0) | `cancelled`: libera crédito |
| País sin envíos | `country: BR` | `cancelled`: reembolsa, libera stock y crédito |
| Crédito insuficiente | cliente `c-1002` (límite 200,00) | `cancelled` en el primer paso |
| Respuesta perdida | `payment_token: tok_timeout` | `cancelled` a los ~30 s por timeout, con reembolso |

Datos de ejemplo: clientes `c-1001` (activo), `c-1002` (poco crédito) y `c-1003` (inactivo). Productos `TEC-001`, `MOU-002`, `MON-003` (stock 3) y `CAB-004` (sin stock).

## La Saga

```
order.created ─▶ customer.validate ─▶ inventory.reserve ─▶ payment.process ─▶ shipping.create ─▶ order.confirm
                       │                     │                    │                   │
                 customer.release ◀── inventory.release ◀── payment.refund ◀── shipping.cancel ──▶ order.cancel
```

- Si un paso **falla**, se compensan en orden inverso los pasos anteriores y se cancela el pedido.
- Si un paso **no responde en 30 s**, se compensa también ese paso, porque no se sabe si llegó a ejecutarse.
- Si una compensación no responde, se reintenta. Después de 10 intentos la Saga queda `STUCK` y se retoma sola si la respuesta llega más tarde.

Estados de la Saga: `RUNNING → COMPLETED`, o `RUNNING → COMPENSATING → CANCELLED` (`STUCK` si una compensación no responde).

## Reglas que cumplen todos los servicios

Son las que permiten que servicios en 8 lenguajes se entiendan:

1. **El mismo sobre JSON** (`contracts/schemas/envelope.schema.json`): `message_id`, `saga_id`, `type`, `version`, `occurred_at`, `source` y `payload`. En AMQP se envía con `content_type=application/json`, `message_id`, `correlation_id = saga_id`, `type` y entrega persistente. En Java se evita la serialización nativa y el header `__TypeId__`.
2. **Dinero en centavos enteros** y fechas en ISO-8601 UTC.
3. **La topología se declara una sola vez**, en `infra/rabbitmq/definitions.json`. Los servicios no declaran colas: solo publican y consumen. Así se evitan los errores `PRECONDITION_FAILED` por argumentos distintos.
4. **Idempotencia.** Cada servicio guarda los `message_id` que ya procesó. Los participantes guardan además la respuesta que enviaron y la reenvían igual si el comando llega duplicado.
5. **Marcas de compensación.** Si la compensación llega antes que el comando (caso de timeout), el participante deja una marca (`RELEASED`, `VOIDED`, `CANCELLED`) y rechaza el comando cuando llega tarde.
6. **Un lock por pedido** (`pg_advisory_xact_lock`) en cada participante, para que dos mensajes del mismo pedido no se procesen a la vez.
7. **Outbox** en Order y en el orquestador: el cambio de estado y el mensaje se guardan en la misma transacción, y un relay los publica con *publisher confirms*.
8. **Ack manual** después de guardar y publicar. Ante un error técnico se hace `nack` con requeue; la quorum queue cuenta las entregas y manda el mensaje a `saga.dlx` / `saga.dead-letters` después de 5.
9. **Si se pierde la conexión**, el proceso termina y Docker lo reinicia (`restart: unless-stopped`). La excepción es .NET, que reconecta solo.

## RabbitMQ

- Clúster de 3 nodos con **quorum queues** replicadas en los tres.
- Exchanges: `domain.events` (topic), `saga.commands` (direct), `saga.replies` (direct) y `saga.dlx` (fanout).
- La tabla completa de colas y bindings está en `contracts/asyncapi.yaml` y en `infra/rabbitmq/definitions.json`.
- Los servicios se conectan a `rabbitmq1`. Si quieres tolerar la caída de ese nodo, pon un balanceador TCP (HAProxy) delante de los tres, o pasa a cada cliente la lista de nodos.

## Estructura

```
contracts/            asyncapi.yaml + JSON Schemas de los mensajes
infra/                rabbitmq (config, definitions), postgres, traefik, prometheus
services/<servicio>-<lenguaje>/
frontend/             Angular (tienda + monitor de operación)
scripts/e2e.sh        prueba de punta a punta
docker-compose.yml
```

## Estado

- **Verificado:** infraestructura (clúster de 3 nodos, colas, DLX), Order, Orchestrator, Customer, Inventory, Payment, Shipping, Audit y Catalog. Cada uno se compiló y se ejecutó contra RabbitMQ y Postgres reales, y los 6 escenarios de `scripts/e2e.sh` pasan.
- **Verificado (frontend):** compila en modo producción, pasan los tests unitarios y se recorrieron con Playwright contra el backend real los casos confirmado, tarjeta rechazada y sin cobertura, además del monitor. La imagen Docker del frontend se construyó y sirvió la aplicación.
- **Sin verificar:** Notification (Elixir), porque no se pudo compilar en el entorno donde se escribió. Los Dockerfiles de los servicios de backend tampoco se probaron con `docker compose build`: se ejecutaron directamente en el host.
- **Pendiente:** los dashboards de Grafana y las trazas con OpenTelemetry.
