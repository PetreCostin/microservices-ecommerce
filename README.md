# Microservices E-commerce Backend

![CI](https://github.com/PetreCostin/microservices-ecommerce/actions/workflows/ci.yml/badge.svg)

An e-commerce backend split into **four Node.js + TypeScript microservices** behind an **API gateway**. The point is the hard parts of distributed systems: services that fail, slow networks, partial failures and keeping data consistent across services.

```
                 ┌───────────────────────────┐
  client ──────► │  gateway :8080            │  auth, rate limit, request id, /health/all
                 └──────┬─────────────┬──────┘
                        │             │
               ┌────────▼───┐   ┌─────▼──────┐      ┌──────────────┐
               │ catalog    │◄──┤ orders     ├─────►│ inventory    │
               │ :4001      │   │ :4003      │      │ :4002        │
               │ products,  │   │ saga,      │      │ stock,       │
               │ prices     │   │ breaker    │      │ reservations │
               └────────────┘   └────────────┘      └──────────────┘
                                                     (internal only)
```

## What it demonstrates

| Pattern | Where |
| --- | --- |
| **API gateway** | One public entry point. Handles API-key auth, rate limiting and request-id assignment, and proxies `/api/<service>/*` to the right service. Inventory is never exposed publicly |
| **Saga with compensation** | Placing an order: read prices from catalog, reserve stock, save the order. Cancelling releases the reservation (compensating action) |
| **Idempotent operations** | Inventory reservations are keyed by `orderId`, so retries never reserve twice. Releasing is idempotent too |
| **All-or-nothing reservations** | If any item is short, nothing is reserved and the response lists exactly what's missing |
| **Circuit breaker** | `orders` stops calling a dead `catalog` after repeated failures and fails fast with `503`, then tries again later (half-open) |
| **Retries with backoff and timeouts** | Every service call has a timeout. Retries only happen on network errors and 5xx, never on 4xx, and only for safe requests |
| **Distributed tracing basics** | `X-Request-Id` flows gateway → orders → catalog/inventory and appears in every service's JSON logs |
| **Aggregated health** | `GET /health/all` on the gateway reports each service as up or down |
| **Server-side pricing** | Prices always come from catalog, never from the client, and are snapshotted on the order |

## Run it

With Docker (each service in its own container):

```bash
docker compose up --build
```

Without Docker (all services in one terminal, with color-coded logs):

```bash
npm install
npm run dev
```

Try it:

```bash
curl localhost:8080/api/catalog/products

curl -X POST localhost:8080/api/orders/orders \
  -H "x-api-key: dev-key" -H "content-type: application/json" \
  -d '{"customerId":"c1","items":[{"productId":"kb-01","quantity":2}]}'

curl localhost:8080/health/all
```

Stop the catalog (`docker compose stop catalog`) and place another order. You get a quick `503` with `circuit open` instead of a hanging request.

## Project structure

```
shared/                   library used by every service
  service.ts              Express setup: request id, logging, errors, /health
  httpClient.ts           service-to-service calls: timeout, retries, breaker
  circuitBreaker.ts       closed → open → half-open state machine
  logger.ts               structured JSON logs
services/
  gateway/                public entry point and proxy
  catalog/                products and prices
  inventory/              stock and reservations
  orders/                 order saga
tests/
  resilience.test.ts      circuit breaker and retry behavior
  e2e.test.ts             all 4 services on random ports, tested through the gateway
```

Every service exports a `createXxxApp()` factory, separate from its `server.ts` entry point. The end-to-end tests start the whole system in-process, with real HTTP between services, in under a second.

## Next steps for production

- A database per service (Postgres for orders, Redis for inventory) instead of in-memory state
- Async events (`OrderPlaced`, `OrderCancelled`) over a broker such as RabbitMQ or Kafka, with the outbox pattern
- OpenTelemetry tracing instead of request ids only
- JWT auth at the gateway, Kubernetes manifests

## Testing

```bash
npm test
```

## License

MIT
