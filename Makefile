COMPOSE := docker compose --env-file .env -f infra/docker-compose.yml

.PHONY: up down test e2e seed logs ps check-dbs proto

.env:
	cp .env.example .env

up: .env
	$(COMPOSE) up -d --build --wait

down:
	$(COMPOSE) down

# Unitarias + integración (Testcontainers) + e2e. Requiere `make up` y `make seed`.
test:
	pnpm install --frozen-lockfile
	pnpm turbo run test
	set -a && . ./.env && set +a && pnpm --filter @techstore/auth test:e2e
	pnpm --filter @techstore/catalog test:integration
	pnpm --filter @techstore/inventory test:integration
	pnpm --filter @techstore/order test:integration
	pnpm --filter @techstore/payment test:integration
	pnpm --filter @techstore/notification test:integration
	$(MAKE) e2e

# Saga completa contra el stack levantado vía Kong (requiere `make up` y `make seed`).
e2e:
	set -a && . ./.env && set +a && pnpm --filter @techstore/e2e e2e

# 1 admin, 1 cliente, 30 productos y su stock (idempotente).
seed: .env
	$(COMPOSE) exec -T auth node dist/seed.js
	$(COMPOSE) exec -T catalog /catalog seed
	$(COMPOSE) exec -T inventory /inventory seed

logs:
	$(COMPOSE) logs -f --tail=100

ps:
	$(COMPOSE) ps

# Regenera el código Go de inventory a partir de packages/contracts/proto (requiere protoc).
proto:
	protoc -I packages/contracts/proto --go_out=services/inventory/gen/inventory/v1 --go_opt=paths=source_relative \
	  --go-grpc_out=services/inventory/gen/inventory/v1 --go-grpc_opt=paths=source_relative inventory.proto

check-dbs:
	$(COMPOSE) exec -T postgres sh -c 'psql -U "$$POSTGRES_USER" -d postgres -tAc "SELECT datname FROM pg_database WHERE datname LIKE '"'"'%\_db'"'"' ORDER BY 1"'
