# Arquitectura de TechStore

E-commerce distribuido y orientado a eventos. El navegador carga un **Shell** con tres
microfrontends; toda llamada al backend pasa por **Kong**. Seis microservicios (cuatro en NestJS,
dos en Go) tienen cada uno **su propia base de datos** y se coordinan con eventos en **RabbitMQ**
(la saga «Comprar»). La única llamada síncrona entre servicios en el flujo de compra es la
consulta de stock por **gRPC**.

## 1. Vista general

```mermaid
flowchart LR
  subgraph Navegador
    shell["Shell (host) :3000<br/>layout, sesión Zustand"]
    mcat["mfe-catalog :3001"]
    mcart["mfe-cart :3002"]
    mord["mfe-orders :3003"]
    shell -. "Module Federation (runtime)" .-> mcat & mcart & mord
    mcat <-. "CustomEvent<br/>cart:*, order:created" .-> mcart
  end

  kong["Kong DB-less :8000 / gRPC :9080<br/>jwt · rate-limiting · cors · correlation-id<br/>request-size-limiting · prometheus · opentelemetry"]
  shell & mcat & mcart & mord -- "REST + JWT · SSE" --> kong

  subgraph NestJS
    auth[auth]
    order[order]
    payment[payment]
    notif[notification]
  end
  subgraph Go
    catalog["catalog (REST)"]
    inv["inventory (gRPC + consumer)"]
  end

  kong -- "/api/auth" --> auth
  kong -- "/api/products" --> catalog
  kong -- "/api/orders" --> order
  kong -- "/api/notifications (SSE)" --> notif
  kong -- "CheckStock (demo gRPC)" --> inv

  order -- "REST: precios" --> catalog
  order -- "gRPC: CheckStock" --> inv

  bus{{"RabbitMQ<br/>exchange topic techstore.events<br/>colas durables · retry · DLQ"}}
  order & inv & payment <--> bus
  bus --> notif

  subgraph PostgreSQL 16
    adb[(auth_db)]
    cdb[(catalog_db)]
    odb[(orders_db)]
    idb[(inventory_db)]
    pdb[(payments_db)]
  end
  auth --- adb
  catalog --- cdb
  order --- odb
  inv --- idb
  payment --- pdb
  redis[(Redis)]
  catalog -- "caché de listados" --- redis

  subgraph Observabilidad
    prom[Prometheus :9090] --> graf[Grafana :3300]
    jaeger[Jaeger :16686]
  end
  prom -. "/metrics" .-> kong & auth & catalog & order & inv & payment & notif & bus
  kong & order & inv & payment & catalog & notif & auth -. "OTLP" .-> jaeger
```

| Pieza        | Tecnología                          | Responsabilidad                                                      |
| ------------ | ----------------------------------- | -------------------------------------------------------------------- |
| Shell        | React 18, Webpack 5 MF, Zustand     | Layout, rutas, login/registro, sesión y cliente HTTP con refresh     |
| mfe-catalog  | React, TanStack Query               | Listado, búsqueda, filtros y detalle; emite `cart:item-added`        |
| mfe-cart     | React                               | Carrito en `localStorage`, checkout validado, `POST /api/orders`     |
| mfe-orders   | React, TanStack Query, EventSource  | Lista y detalle de pedidos con estado en vivo (SSE)                  |
| Kong         | Kong 3 DB-less (`gateway/kong.yml`) | Único punto de entrada: JWT, límites, CORS, correlation-id, métricas |
| auth         | NestJS, TypeORM, argon2             | Registro, login, refresh rotativo, roles; emite JWT HS256            |
| catalog      | Go, chi, pgx, Redis                 | CRUD de productos (escritura solo admin) con caché                   |
| inventory    | Go, gRPC, pgx                       | Stock y reservas; `CheckStock` gRPC; consume `order.created` y pagos |
| order        | NestJS, TypeORM, Outbox             | Crea pedidos y orquesta su estado según los eventos de la saga       |
| payment      | NestJS, TypeORM, Outbox             | Cobro simulado por tokens de prueba                                  |
| notification | NestJS                              | Correo simulado (log) y SSE de cambios de estado por usuario         |

## 2. Secuencia de «Comprar» (saga coreografiada)

```mermaid
sequenceDiagram
  autonumber
  actor U as Cliente (mfe-cart)
  participant K as Kong
  participant O as Order
  participant C as Catalog
  participant I as Inventory
  participant MQ as RabbitMQ
  participant P as Payment
  participant N as Notification

  U->>K: POST /api/orders (JWT)
  K->>K: valida JWT, rate limit, X-Correlation-ID, traceparent
  K->>O: POST /api/orders
  O->>O: valida DTO
  O->>C: GET /products/:id (precios reales)
  O->>I: gRPC CheckStock
  I-->>O: disponible
  O->>O: TX: pedido PENDING + order.created en outbox
  O-->>U: 201 {status: PENDING}
  U->>N: SSE /api/notifications/stream (vía Kong)
  O->>MQ: relay del outbox publica order.created
  MQ->>N: order.created → «pedido recibido»
  MQ->>I: order.created
  alt hay stock
    I->>I: TX: reservar + processed_events
    I->>MQ: stock.reserved
    MQ->>P: stock.reserved
    alt pago aprobado (tok_visa)
      P->>MQ: payment.approved (outbox)
      MQ->>I: payment.approved → reserva COMMITTED
      MQ->>O: payment.approved
      O->>MQ: order.confirmed (outbox)
      MQ->>N: order.confirmed
      N-->>U: SSE order-status CONFIRMED
    else pago rechazado
      P->>MQ: payment.failed (outbox)
      MQ->>I: payment.failed → libera stock (compensación)
      MQ->>O: payment.failed
      O->>MQ: order.cancelled (outbox)
      MQ->>N: order.cancelled
      N-->>U: SSE order-status CANCELLED (motivo)
    end
  else sin stock
    I->>MQ: stock.failed (motivo)
    MQ->>O: stock.failed
    O->>MQ: order.cancelled (outbox)
    MQ->>N: order.cancelled
    N-->>U: SSE order-status CANCELLED (motivo)
  end
```

- Es una saga **coreografiada**: nadie da órdenes; cada servicio reacciona a eventos y publica
  los suyos. Order es dueño del estado del pedido y la máquina de estados no retrocede
  (`PENDING → CONFIRMED | CANCELLED`).
- La consulta gRPC del paso 6 es orientativa (rechazo temprano y 503 si Inventory no responde);
  la reserva del paso 13 es la que decide, dentro de una transacción con bloqueo de filas.
- Toda la secuencia comparte **un único trace** en Jaeger y el mismo `correlationId` en los logs.

## 3. Eventos

```mermaid
flowchart LR
  O[order] -- order.created --> X((techstore.events))
  X -- order.created --> qi[inventory.order-created] --> I[inventory]
  X -- order.created --> qp1[payment.order-created] --> P[payment]
  I -- "stock.reserved / stock.failed" --> X
  X -- stock.reserved --> qp2[payment.stock-reserved] --> P
  X -- stock.failed --> qo1[order.stock-failed] --> O
  P -- "payment.approved / payment.failed" --> X
  X -- payment.approved --> qo2[order.payment-approved] --> O
  X -- payment.failed --> qo3[order.payment-failed] --> O
  X -- payment.approved --> qi2[inventory.payment-approved] --> I
  X -- payment.failed --> qi3[inventory.payment-failed] --> I
  O -- "order.confirmed / order.cancelled" --> X
  X -- "order.created / confirmed / cancelled" --> qn[notification.email] --> N[notification]
  X -- "order.* (cola efímera por réplica)" --> qs[SSE] --> N
```

| Routing key        | Productor | Consumidores               | Payload v1                                       |
| ------------------ | --------- | -------------------------- | ------------------------------------------------ |
| `order.created`    | order     | inventory, payment, notif. | `orderId, userId, items[], total, paymentToken?` |
| `stock.reserved`   | inventory | payment                    | `orderId, userId, total`                         |
| `stock.failed`     | inventory | order                      | `orderId, userId, reason`                        |
| `payment.approved` | payment   | order, inventory           | `orderId, userId, paymentId, amount`             |
| `payment.failed`   | payment   | order, inventory           | `orderId, userId, reason`                        |
| `order.confirmed`  | order     | notification               | `orderId, userId`                                |
| `order.cancelled`  | order     | notification               | `orderId, userId, reason`                        |

**Garantías de entrega**

```mermaid
flowchart LR
  q[cola] -- "error transitorio" --> r1[q.retry.1 · TTL 1 s] --> q
  q -- "2º fallo" --> r2[q.retry.2 · TTL 5 s] --> q
  q -- "3er fallo" --> r3[q.retry.3 · TTL 25 s] --> q
  q -- "4º fallo o error permanente<br/>(no cumple el contrato)" --> dlq[q.dlq]
```

- Sobre común `eventId, type, version, occurredAt, correlationId, payload`; esquemas Zod
  versionados en `packages/contracts` (y exportados a JSON Schema para Go). Las pruebas de
  contrato verifican que cada consumer acepta los ejemplos publicados y rechaza los inválidos.
- **Outbox** en order y payment: el evento se guarda en la misma transacción que el cambio de
  estado y un relay lo publica con confirmaciones del broker (`FOR UPDATE SKIP LOCKED`).
- **Consumers idempotentes**: tabla `processed_events` por servicio (el `eventId` se registra en
  la misma transacción que el efecto); inventory guarda además el evento resultante para
  republicarlo si llega un duplicado.
- Cabeceras de cada mensaje: `x-correlation-id`, `traceparent` y, en reintentos,
  `x-retry-count`, `x-last-error`, `x-original-routing-key`.

## 4. Datos: una base por servicio

```mermaid
erDiagram
  USERS {
    uuid id PK
    varchar email UK
    varchar password_hash
    varchar role "admin | customer"
    varchar refresh_token_hash
  }
  PRODUCTS {
    uuid id PK
    varchar sku UK
    varchar name
    varchar category
    varchar brand
    int price_cents
  }
  STOCK {
    uuid product_id PK "id de catalog (sin FK entre BD)"
    int available
    int reserved
  }
  RESERVATIONS {
    uuid order_id PK
    uuid product_id PK, FK
    int quantity
    varchar status "RESERVED | RELEASED | COMMITTED"
  }
  ORDERS {
    uuid id PK
    uuid user_id "id de auth"
    varchar status "PENDING | CONFIRMED | CANCELLED"
    int total_cents
    varchar cancel_reason
    jsonb shipping_address
  }
  ORDER_ITEMS {
    uuid id PK
    uuid order_id FK
    uuid product_id
    varchar product_name "copia en el momento de la compra"
    int quantity
    int unit_price_cents
  }
  PAYMENTS {
    uuid id PK
    uuid order_id UK
    uuid user_id
    int amount_cents
    varchar payment_token
    varchar status
    varchar failure_reason
  }
  OUTBOX {
    uuid id PK
    varchar routing_key
    jsonb payload
    jsonb trace_context
    timestamptz published_at
    int attempts
  }
  PROCESSED_EVENTS {
    uuid event_id PK
    varchar routing_key
  }
  STOCK ||--o{ RESERVATIONS : "reserva"
  ORDERS ||--|{ ORDER_ITEMS : "contiene"
```

| Base           | Servicio  | Tablas                                                |
| -------------- | --------- | ----------------------------------------------------- |
| `auth_db`      | auth      | `users`                                               |
| `catalog_db`   | catalog   | `products` (+ caché en Redis)                         |
| `inventory_db` | inventory | `stock`, `reservations`, `processed_events`           |
| `orders_db`    | order     | `orders`, `order_items`, `outbox`, `processed_events` |
| `payments_db`  | payment   | `payments`, `outbox`, `processed_events`              |

- No hay claves foráneas ni consultas entre bases: los servicios solo comparten **identificadores**
  (`productId`, `userId`, `orderId`). Order copia nombre y precio de cada producto en
  `order_items`, para que el pedido no cambie si el catálogo cambia.
- Cada servicio aplica sus migraciones al arrancar (TypeORM en NestJS, golang-migrate en Go).
- Notification no tiene base: su estado (conexiones SSE) vive en memoria.

## 5. Transversal

- **Seguridad**: Kong valida firma, `exp` e `iss` del JWT; el servicio vuelve a validar y aplica
  roles con Guards (defensa en profundidad). Secretos solo por variables de entorno.
- **Observabilidad**: logs JSON con `correlationId` y `trace_id`; `/metrics` en cada servicio;
  trazas OpenTelemetry → Jaeger; dashboard de Grafana provisionado. Detalle en el README.
- **Salud**: cada servicio expone `/health` (BD y broker) usado por los healthchecks de Compose;
  `make up` espera a que todo esté sano.
- **Escalado**: los servicios son sin estado (salvo las conexiones SSE) y se pueden replicar con
  `docker compose up --scale <servicio>=N` (ver README).
