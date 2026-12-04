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

## Comandos

| Comando     | Qué hace                                                             |
| ----------- | -------------------------------------------------------------------- |
| `make up`   | Levanta la infraestructura en segundo plano                          |
| `make down` | Detiene los contenedores (conserva volúmenes)                        |
| `make test` | Pruebas unitarias (Turbo) + integración de auth (requiere `make up`) |
| `make seed` | Crea el usuario admin                                                |
| `make logs` | Sigue los logs de todos los contenedores                             |

Las bases se crean con `infra/postgres/init-databases.sh` solo cuando el volumen está vacío.
Para recrearlas: `docker compose --env-file .env -f infra/docker-compose.yml down -v` y `make up`.

## Estructura

```
apps/       shell, mfe-catalog, mfe-cart, mfe-orders
services/   auth, catalog, inventory, order, payment, notification
gateway/    Kong DB-less
packages/   contracts (eventos Zod + inventory.proto), ui
infra/      docker-compose e init de Postgres
docs/       decisiones y documentación
```

## Contratos

`packages/contracts` define el sobre común de eventos (`eventId`, `type`, `version`,
`occurredAt`, `correlationId`, `payload`), un esquema Zod por routing key y versión, y
`parseEvent(routingKey, data)` para validar mensajes entrantes. `proto/inventory.proto`
define `CheckStock`, `ReserveStock` y `ReleaseStock`.
