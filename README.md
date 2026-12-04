# TechStore

E-commerce distribuido y orientado a eventos (curso "Desarrollo de Aplicaciones Web").
Contexto completo y reglas del proyecto: [CLAUDE.md](CLAUDE.md). Decisiones: [docs/decisiones.md](docs/decisiones.md).

## Requisitos

- Docker con Compose v2.20+
- Node.js 22 y pnpm 10 (`corepack enable`)
- make

## Arranque rápido

```bash
cp .env.example .env   # ajusta las contraseñas
make up                # levanta Postgres, RabbitMQ y Redis y espera a que estén sanos
make check-dbs         # lista las 5 bases: auth_db, catalog_db, inventory_db, orders_db, payments_db
```

`docker compose up` desde la raíz también funciona (incluye `infra/docker-compose.yml`).

| Servicio            | URL / puerto                                |
| ------------------- | ------------------------------------------- |
| PostgreSQL 16       | `localhost:5432`                            |
| RabbitMQ (AMQP)     | `localhost:5672`                            |
| RabbitMQ Management | http://localhost:15672 (usuario del `.env`) |
| Redis               | `localhost:6379`                            |
| Shell (frontend)    | http://localhost:3000                       |
| Remote Catálogo     | http://localhost:3001 (`remoteEntry.js`)    |
| Remote Carrito      | http://localhost:3002 (`remoteEntry.js`)    |
| Remote Pedidos      | http://localhost:3003 (`remoteEntry.js`)    |
| Grafana             | http://localhost:3300 (usuario del `.env`)  |
| Jaeger (trazas)     | http://localhost:16686                      |
| Prometheus          | http://localhost:9090                       |

## Auth vía API Gateway (Kong, puerto 8000)

```bash
curl -X POST localhost:8000/api/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"ana@techstore.dev","password":"Secreta123!"}'
curl -X POST localhost:8000/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"ana@techstore.dev","password":"Secreta123!"}'      # → accessToken, refreshToken
curl localhost:8000/api/auth/me -H "Authorization: Bearer <accessToken>"
curl -X POST localhost:8000/api/auth/refresh -H 'Content-Type: application/json' \
  -d '{"refreshToken":"<refreshToken>"}'
```

- Sin token, `/api/auth/me` responde **401** (lo corta Kong). `/api/auth/users` exige rol `admin` (**403** para customers).
- Rate limit: 20 req/min por IP en `/api/auth/*` y 300 req/min global → **429**.
- `make seed` crea el admin con `ADMIN_EMAIL` / `ADMIN_PASSWORD` del `.env`.
- Swagger: http://localhost:8000/api/auth/docs · Health: `GET /health` dentro de la red de Docker.

## Catálogo vía Kong

```bash
curl 'localhost:8000/api/products?page=1&pageSize=12'          # listado paginado (público)
curl 'localhost:8000/api/products?q=sony&category=audio'        # búsqueda por texto + categoría
curl localhost:8000/api/products/categories                     # categorías disponibles
curl localhost:8000/api/products/<id>                           # detalle
curl -X POST localhost:8000/api/products -H "Authorization: Bearer <token admin>" \
  -H 'Content-Type: application/json' \
  -d '{"sku":"ACC-001","name":"Cable USB-C","category":"accesorios","brand":"Anker","priceCents":1299}'
```

- Crear, editar (`PUT`) y borrar exige JWT (Kong → **401** sin token) y rol `admin` (servicio → **403** para clientes).
- Listados y detalle se cachean en Redis; cualquier escritura los invalida.
- `make seed` crea el admin y el cliente del `.env` y 30 productos (idempotente).
- Si cambias `gateway/kong.yml`: `docker compose --env-file .env -f infra/docker-compose.yml restart kong`.

## Pedidos y saga (Order + Inventory)

```bash
TOKEN=<accessToken del cliente>
curl -X POST localhost:8000/api/orders -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"items":[{"productId":"<id>","quantity":1}],
  "shippingAddress":{"fullName":"Ana","line1":"Av. 1","city":"Lima","phone":"987654321"}}'  # 201 PENDING
curl localhost:8000/api/orders -H "Authorization: Bearer $TOKEN"          # solo mis pedidos
curl localhost:8000/api/orders/<id> -H "Authorization: Bearer $TOKEN"
```

1. Order valida el DTO (`shippingAddress` opcional), toma precios de Catalog (REST) y consulta `CheckStock` (gRPC; 503 si Inventory no responde). La consulta es orientativa: la reserva de Inventory decide y, sin stock, el pedido termina **CANCELLED** con el motivo.
2. Guarda el pedido `PENDING` y `order.created` en la tabla `outbox` en la misma transacción; el relay lo publica en `techstore.events`.
3. Inventory consume `order.created`, reserva y publica `stock.reserved` o `stock.failed`.
4. Payment cobra (simulado) al recibir `stock.reserved` y publica `payment.approved` o `payment.failed`.
5. Order pasa a `CONFIRMED` (`order.confirmed`) o a `CANCELLED` (`order.cancelled`). Con `payment.failed`, Inventory libera el stock reservado; con `payment.approved`, lo consolida.
6. Notification envía el correo (simulado) y emite cada cambio por SSE.

### Lo que está simulado

- **Pagos**: no hay pasarela real. El pedido admite `paymentToken`: `tok_visa` (por defecto) aprueba; `tok_chargeDeclined` y `tok_insufficientFunds` rechazan. También se rechaza todo importe mayor que `PAYMENT_MAX_AMOUNT_CENTS` (500000 = 5000 USD).
- **Correo**: no se envía nada; Notification escribe un log JSON `"message":"correo enviado (simulado)"` con asunto y cuerpo (`make logs`).

### Notificaciones en tiempo real (SSE)

```bash
curl -N "localhost:8000/api/notifications/stream?access_token=$TOKEN"
# o con cabecera: curl -N localhost:8000/api/notifications/stream -H "Authorization: Bearer $TOKEN"
```

Eventos: `connected`, `order-status` (`{orderId, status, reason?}`) y `heartbeat` cada 15 s.

Cada cola tiene `.retry.1..3` (1 s, 5 s, 25 s) y `.dlq`. Para ver los eventos: RabbitMQ Management → Queues.
Tras `make seed`, la _PlayStation 5 Slim_ tiene 1 unidad: dos pedidos simultáneos muestran el caso CANCELLED.

### gRPC vía Kong (demostración REST vs gRPC)

```bash
grpcurl -plaintext -import-path packages/contracts/proto -proto inventory.proto \
  -d '{"items":[{"product_id":"<id>","quantity":2}]}' \
  localhost:9080 techstore.inventory.v1.InventoryService/CheckStock
```

Kong solo publica `CheckStock` (puerto 9080, HTTP/2); `ReserveStock`/`ReleaseStock` son internos.

## Frontend: microfrontends (Module Federation)

Abre http://localhost:3000. El **Shell** (host) tiene el layout, la navegación, login/registro y la
sesión (Zustand, persistida en `localStorage`). Su cliente HTTP solo habla con Kong (`:8000`): ante
un 401 renueva el access token con `POST /api/auth/refresh` (una sola renovación aunque fallen
varias peticiones a la vez), reintenta una vez y, si el refresh falla, cierra la sesión.

- `apps/mfe-catalog` es un remote que expone `./App` (listado con búsqueda, filtro por categoría y
  paginación en la URL, y detalle; TanStack Query). El Shell lo carga en runtime con `lazy` al
  entrar en `/catalog`.
- `packages/ui` (Button, Card, Input con Tailwind) lo **expone el Shell** como `shell/ui` y lo
  **consume** el remote del catálogo. `react`, `react-dom`, `react-router-dom` y
  `@tanstack/react-query` se comparten como `singleton`.
- Si el remote no responde, un ErrorBoundary muestra un aviso con «Reintentar» y el resto del
  Shell sigue funcionando. Pruébalo con
  `docker compose --env-file .env -f infra/docker-compose.yml stop mfe-catalog`.
- Cada app se construye con `infra/docker/spa.Dockerfile` (webpack + nginx, `/health`). Las URLs
  públicas (`PUBLIC_API_URL`, `PUBLIC_SHELL_URL`, `PUBLIC_MFE_CATALOG_URL`) se fijan en build.
- Desarrollo sin Docker: `pnpm --filter @techstore/shell dev` y `pnpm --filter @techstore/mfe-<app> dev`
  (los remotes necesitan el Shell en marcha: de él toman la UI y la sesión).

### Carrito, checkout y pedidos

- `apps/mfe-cart` (remote, `/cart`): carrito persistido en `localStorage` (`techstore.cart.v1`,
  máx. 20 uds. por producto) y checkout con formulario validado (nombre, dirección, ciudad,
  teléfono, método de pago simulado y condiciones) que llama a `POST /api/orders`. Expone `./App` y
  `./runtime`, la parte sin UI que el Shell arranca al cargar para escuchar `cart:item-added`.
- `apps/mfe-orders` (remote, `/orders`): lista y detalle con su estado. Se conecta al SSE de
  Notification (vía Kong) y aplica cada `order-status` a la caché de TanStack Query: el pedido pasa
  de PENDING a CONFIRMED o CANCELLED (con su motivo) sin recargar. Si el stream se cae (p. ej.
  token caducado), renueva la sesión y reconecta con backoff.
- **Comunicación entre MFEs**: solo `CustomEvent` sobre `window` y el store de sesión del Shell.
  Ningún remote importa a otro. El contrato está en `packages/session` (`BrowserEvents`):

  | Evento            | Quién lo emite → quién escucha                       | `detail`                                          |
  | ----------------- | ---------------------------------------------------- | ------------------------------------------------- |
  | `cart:item-added` | Catálogo → Carrito                                   | `productId, name, priceCents, imageUrl, quantity` |
  | `cart:updated`    | Carrito → Shell (contador) y Catálogo (confirmación) | `count, totalCents`                               |
  | `cart:cleared`    | Carrito → Shell                                      | `reason: 'checkout' \| 'user'`                    |
  | `order:created`   | Carrito → Shell (aviso) y Pedidos (refresca)         | `orderId, totalCents`                             |

- `packages/session` (sesión Zustand, cliente HTTP con refresh y eventos) lo **provee el Shell**
  como singleton; los remotes lo declaran con `import: false`, así que nunca crean su propia copia.
- Si `mfe-cart` no responde, el Shell arranca igual (sin contador) y el catálogo avisa al añadir.

## Observabilidad

| Herramienta        | URL                    | Qué muestra                                                                                                                                         |
| ------------------ | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Grafana            | http://localhost:3300  | Dashboard **TechStore · Visión general** (provisionado, es la página de inicio). Usuario `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` del `.env` |
| Jaeger             | http://localhost:16686 | Trazas distribuidas (OpenTelemetry)                                                                                                                 |
| Prometheus         | http://localhost:9090  | Métricas en bruto y estado de los targets (`/targets`)                                                                                              |
| RabbitMQ (gestión) | http://localhost:15672 | Colas, DLQ y mensajes. Usuario `RABBITMQ_USER` / `RABBITMQ_PASSWORD`                                                                                |

- **Logs**: todos en JSON por stdout (`make logs`). Cada línea lleva `correlationId` (lo genera
  Kong en `X-Correlation-ID` y viaja en los metadatos gRPC y en las cabeceras de RabbitMQ) y
  `trace_id`/`span_id`, para saltar del log a la traza. Kong registra sus accesos en JSON con el
  plugin `file-log`, sin el JWT (ni la cabecera `Authorization` ni `?access_token=`).
- **Métricas**: cada servicio expone `GET /metrics` en la red interna (no pasa por Kong):
  `techstore_http_request_duration_seconds`, `techstore_grpc_request_duration_seconds` (inventory),
  `techstore_messages_published_total` y `techstore_messages_consumed_total` (resultado `ok`,
  `retry` o `dlq`). Kong publica las suyas con el plugin `prometheus` y RabbitMQ el tamaño de cada
  cola (incluidas las `*.dlq`) con `rabbitmq_prometheus`.
- **Trazas**: Kong abre el span raíz (plugin `opentelemetry`) y propaga `traceparent` (W3C). Los
  servicios NestJS usan el SDK de Node con auto-instrumentación (HTTP, Express, Nest, pg, gRPC,
  fetch, Redis) y los de Go `otelhttp`/`otelgrpc`. El salto por RabbitMQ se instrumenta a mano:
  `traceparent` viaja en las cabeceras del mensaje y el Outbox guarda el contexto
  (`outbox.trace_context`) para que la publicación diferida siga en la misma traza.
  Una compra produce **una única traza** Kong → Order → (Catalog, Inventory por gRPC) →
  Inventory → Payment → Order → Notification.
- Para encontrar la traza de una petición: en Jaeger busca por servicio `order` y la etiqueta
  `techstore.correlation_id=<X-Correlation-ID>`, o copia el `trace_id` de cualquier log.

## Comandos

| Comando     | Qué hace                                                                         |
| ----------- | -------------------------------------------------------------------------------- |
| `make up`   | Levanta la infraestructura en segundo plano                                      |
| `make down` | Detiene los contenedores (conserva volúmenes)                                    |
| `make test` | Unitarias + integración (Testcontainers) + e2e; requiere `make up` y `make seed` |
| `make e2e`  | Saga vía Kong, observabilidad (traza, métricas, logs) y frontend con Playwright  |
| `make seed` | Crea el usuario admin                                                            |
| `make logs` | Sigue los logs de todos los contenedores                                         |

La prueba del frontend usa Playwright: la primera vez instala el navegador con
`pnpm --filter @techstore/e2e exec playwright install chromium`. Apaga y vuelve a encender
`mfe-catalog` y `mfe-cart` para comprobar los fallbacks.

Las bases se crean con `infra/postgres/init-databases.sh` solo cuando el volumen está vacío.
Para recrearlas: `docker compose --env-file .env -f infra/docker-compose.yml down -v` y `make up`.

## Estructura

```
apps/       shell, mfe-catalog, mfe-cart, mfe-orders
services/   auth, catalog, inventory, order, payment, notification
gateway/    Kong DB-less
packages/   contracts (eventos Zod + inventory.proto), nest-common (bus, outbox, guard JWT), ui, session
tests/e2e/  saga completa (vía Kong) y frontend (Playwright) contra el stack
infra/      docker-compose, init de Postgres, Dockerfiles comunes (NestJS y SPA), nginx y
            observabilidad (Prometheus, Grafana provisionado, plugins de RabbitMQ)
docs/       decisiones y documentación
```

## Contratos

`packages/contracts` define el sobre común de eventos (`eventId`, `type`, `version`,
`occurredAt`, `correlationId`, `payload`), un esquema Zod por routing key y versión, y
`parseEvent(routingKey, data)` para validar mensajes entrantes. `proto/inventory.proto`
define `CheckStock`, `ReserveStock` y `ReleaseStock`.
