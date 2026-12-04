COMPOSE := docker compose --env-file .env -f infra/docker-compose.yml

.PHONY: up down test seed logs ps check-dbs

.env:
	cp .env.example .env

up: .env
	$(COMPOSE) up -d --build --wait

down:
	$(COMPOSE) down

# Unitarias de todo el monorepo + integración (requiere `make up`).
test:
	pnpm install --frozen-lockfile
	pnpm turbo run test
	set -a && . ./.env && set +a && pnpm --filter @techstore/auth test:e2e

seed: .env
	$(COMPOSE) exec -T auth node dist/seed.js

logs:
	$(COMPOSE) logs -f --tail=100

ps:
	$(COMPOSE) ps

check-dbs:
	$(COMPOSE) exec -T postgres sh -c 'psql -U "$$POSTGRES_USER" -d postgres -tAc "SELECT datname FROM pg_database WHERE datname LIKE '"'"'%\_db'"'"' ORDER BY 1"'
