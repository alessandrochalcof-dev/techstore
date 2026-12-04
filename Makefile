COMPOSE := docker compose --env-file .env -f infra/docker-compose.yml

.PHONY: up down test seed logs ps check-dbs

.env:
	cp .env.example .env

up: .env
	$(COMPOSE) up -d --wait

down:
	$(COMPOSE) down

test:
	pnpm install --frozen-lockfile
	pnpm turbo run test

seed: .env
	@echo "Aún no hay datos que sembrar: cada servicio añadirá su seed en su fase."

logs:
	$(COMPOSE) logs -f --tail=100

ps:
	$(COMPOSE) ps

check-dbs:
	$(COMPOSE) exec -T postgres sh -c 'psql -U "$$POSTGRES_USER" -d postgres -tAc "SELECT datname FROM pg_database WHERE datname LIKE '"'"'%\_db'"'"' ORDER BY 1"'
