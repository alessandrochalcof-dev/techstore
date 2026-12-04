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

## Comandos

| Comando     | Qué hace                                         |
| ----------- | ------------------------------------------------ |
| `make up`   | Levanta la infraestructura en segundo plano      |
| `make down` | Detiene los contenedores (conserva volúmenes)    |
| `make test` | Instala dependencias y corre las pruebas (Turbo) |
| `make seed` | Carga datos de ejemplo                           |
| `make logs` | Sigue los logs de todos los contenedores         |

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
