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
  -H 'Content-Type: application/json' -d '{"items":[{"productId":"<id>","quantity":1}]}'   # 201 PENDING
curl localhost:8000/api/orders -H "Authorization: Bearer $TOKEN"          # solo mis pedidos
curl localhost:8000/api/orders/<id> -H "Authorization: Bearer $TOKEN"
```

1. Order valida el DTO, toma precios de Catalog (REST) y consulta `CheckStock` (gRPC). Sin stock → **409**.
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

## Comandos

| Comando     | Qué hace                                                                         |
| ----------- | -------------------------------------------------------------------------------- |
| `make up`   | Levanta la infraestructura en segundo plano                                      |
| `make down` | Detiene los contenedores (conserva volúmenes)                                    |
| `make test` | Unitarias + integración (Testcontainers) + e2e; requiere `make up` y `make seed` |
| `make e2e`  | Solo la saga completa contra el stack (vía Kong)                                 |
| `make seed` | Crea el usuario admin                                                            |
| `make logs` | Sigue los logs de todos los contenedores                                         |

Las bases se crean con `infra/postgres/init-databases.sh` solo cuando el volumen está vacío.
Para recrearlas: `docker compose --env-file .env -f infra/docker-compose.yml down -v` y `make up`.

## Estructura

```
apps/       shell, mfe-catalog, mfe-cart, mfe-orders
services/   auth, catalog, inventory, order, payment, notification
gateway/    Kong DB-less
packages/   contracts (eventos Zod + inventory.proto), nest-common (bus, outbox, guard JWT), ui
tests/e2e/  saga completa contra el stack
infra/      docker-compose, init de Postgres y Dockerfile común NestJS
docs/       decisiones y documentación
```

## Contratos

`packages/contracts` define el sobre común de eventos (`eventId`, `type`, `version`,
`occurredAt`, `correlationId`, `payload`), un esquema Zod por routing key y versión, y
`parseEvent(routingKey, data)` para validar mensajes entrantes. `proto/inventory.proto`
define `CheckStock`, `ReserveStock` y `ReleaseStock`.
