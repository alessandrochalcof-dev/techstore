COMPOSE := docker compose --env-file .env -f infra/docker-compose.yml

.PHONY: certs up down clean test e2e security seed logs ps check-dbs proto load metrics-check prom-check metrics-e2e alert-test mobile-android-reverse mobile-e2e mobile-install mobile-check mobile-e2e-ios k8s-up k8s-down k8s-status k8s-build k8s-netpol-test k8s-deploy k8s-test k8s-data-test k8s-edge-test k8s-monitor-test k8s-alert-test k8s-grafana k8s-prometheus k8s-security-check k8s-netpol k8s-scan k8s-demo-hpa k8s-demo-rollout k8s-demo-failover k8s-validate

.env:
	cp .env.example .env

# CA local y un certificado por componente (idempotente; solo crea lo que falte o caduque).
certs:
	infra/certs/generate.sh

infra/certs/ca.crt:
	infra/certs/generate.sh

up: .env infra/certs/ca.crt
	$(COMPOSE) up -d --build --wait

down:
	$(COMPOSE) down

# Baja el stack y borra los volúmenes (BD, colas, Grafana). Equivale a `docker compose down -v`;
# `make down -v` no sirve porque make interpreta -v como --version.
clean:
	$(COMPOSE) down -v

# Unitarias + integración (Testcontainers) + e2e. Requiere `make up` y `make seed`.
test:
	pnpm install --frozen-lockfile
	pnpm turbo run test
	pnpm --filter @techstore/catalog test:integration
	pnpm --filter @techstore/inventory test:integration
	pnpm --filter @techstore/order test:integration
	pnpm --filter @techstore/payment test:integration
	pnpm --filter @techstore/notification test:integration
	$(MAKE) mobile-check
	$(MAKE) e2e

# Saga completa contra el stack levantado vía Kong (requiere `make up` y `make seed`).
e2e:
	set -a && . ./.env && set +a && NODE_EXTRA_CA_CERTS=$(CURDIR)/infra/certs/ca.crt pnpm --filter @techstore/e2e e2e

# Pruebas de seguridad: WAF (SQLi/XSS, métodos, tamaño), HTTPS y cabeceras, JWT rechazados,
# puertos internos cerrados y TLS (Postgres/RabbitMQ/gRPC/HTTPS sin la CA correcta).
security:
	set -a && . ./.env && set +a && NODE_EXTRA_CA_CERTS=$(CURDIR)/infra/certs/ca.crt pnpm --filter @techstore/e2e e2e:security-tls
# 30 productos y su stock (idempotente). Los usuarios de prueba los crea Keycloak (realm importado).
seed: .env
	$(COMPOSE) exec -T catalog /catalog seed
	$(COMPOSE) exec -T inventory /inventory seed

# Falla si algún target de Prometheus no está `up` (requiere `make up`).
metrics-check:
	node infra/prometheus/metrics-check.mjs

# promtool check config/rules y amtool check-config (también en CI).
prom-check:
	infra/prometheus/check.sh

# Genera una compra y comprueba que los contadores de negocio suben (requiere make up y seed).
metrics-e2e:
	set -a && . ./.env && set +a && NODE_EXTRA_CA_CERTS=$(CURDIR)/infra/certs/ca.crt pnpm --filter @techstore/e2e e2e:metrics

# Detiene Inventory y espera ServiceDown en Alertmanager y en alert-logger (unos 2 minutos).
alert-test:
	COMPOSE="$(COMPOSE)" NODE_EXTRA_CA_CERTS=$(CURDIR)/infra/certs/ca.crt node tests/alerts/service-down.mjs

# App móvil: instalación propia (apps/mobile/pnpm-workspace.yaml, node-linker=hoisted).
mobile-install:
	pnpm --dir apps/mobile install --frozen-lockfile

# Lint (ESLint + Prettier), typecheck y Jest de la app móvil, como tareas raíz de Turborepo.
mobile-check: mobile-install
	pnpm exec turbo run lint:mobile typecheck:mobile test:mobile

# App móvil: puertos del celular Android (USB) → host. Repetir tras reconectar el cable.
mobile-android-reverse:
	@if [ -f .env ]; then set -a && . ./.env && set +a; fi; bash apps/mobile/scripts/android-reverse.sh

# App móvil contra el stack: login PKCE (techstore-mobile), /api/auth/me 200/401, catálogo, compra
# CONFIRMED y CANCELLED en vivo por SSE y métricas client_platform="android" en Prometheus.
mobile-e2e:
	set -a && . ./.env && set +a && NODE_EXTRA_CA_CERTS=$(CURDIR)/infra/certs/ca.crt node --test --test-concurrency=1 --test-timeout=180000 tests/e2e/mobile-auth.e2e.mjs tests/e2e/mobile-shop.e2e.mjs

# Lo mismo identificándose como la app de iOS (X-Client-Platform: ios).
mobile-e2e-ios:
	MOBILE_PLATFORM=ios $(MAKE) mobile-e2e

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

# Carga sobre POST /api/orders con k6 (contenedor grafana/k6 en la red del compose).
# Variables: RATE (pedidos/s, 4), DURATION (1m), PAYMENT_TOKEN (tok_chargeDeclined).
load:
	set -a; . ./.env; set +a; docker run --rm -i --network techstore-net -v $(CURDIR)/tests/load:/scripts:ro \
	  -v $(CURDIR)/infra/certs/ca.crt:/etc/techstore/tls/ca.crt:ro -e SSL_CERT_FILE=/etc/techstore/tls/ca.crt \
	  -e RATE=$(or $(RATE),4) -e DURATION=$(or $(DURATION),1m) -e PAYMENT_TOKEN=$(or $(PAYMENT_TOKEN),tok_chargeDeclined) \
	  -e KEYCLOAK_TESTS_CLIENT_SECRET -e CUSTOMER_EMAIL -e CUSTOMER_PASSWORD \
	  grafana/k6:1.4.2 run /scripts/orders.k6.js

# --- Kubernetes (k3d). Ver docs/kubernetes.md. Compose debe estar abajo: usan los mismos puertos.
# Crea el clúster (1 server + 2 agents), espera nodos y metrics-server y aplica los namespaces.
# Variables: PUBLIC_HOST (localhost o la IP de la laptop en la LAN), K8S_OVERLAY (dev | lite).
k8s-up:
	bash deploy/k8s/scripts/cluster.sh up

k8s-down:
	bash deploy/k8s/scripts/cluster.sh down

# Nodos, uso de recursos, pods, eventos Warning e imágenes importadas.
k8s-status:
	bash deploy/k8s/scripts/cluster.sh status

# Construye las 9 imágenes con tag <versión>-<commit> y las importa en los 3 nodos.
k8s-build:
	bash deploy/k8s/scripts/build.sh

# Comprueba que el CNI aplica NetworkPolicies (namespace desechable netpol-test).
k8s-netpol-test:
	bash deploy/k8s/scripts/netpol-check.sh

# Instala cert-manager, ajusta Traefik, genera los Secrets que falten y aplica el overlay con el
# tag del último k8s-build y las URLs de PUBLIC_HOST. Espera, en orden, a datos, migraciones,
# Keycloak, servicios, seed, frontends, Kong y WAF. Idempotente.
k8s-deploy:
	bash deploy/k8s/scripts/deploy.sh

# Pruebas de humo (pods, entrada, saga, réplicas de Order e Inventory, app móvil) y E2E de
# Playwright contra el clúster. K8S_E2E_RUNS=3 repite Playwright tres veces.
k8s-test:
	bash deploy/k8s/scripts/test.sh

# Capa de datos: TLS verificado (y rechazo sin la CA correcta), bases, migraciones y topología.
k8s-data-test:
	bash deploy/k8s/scripts/data-check.sh

# Entrada por el Ingress: redirección a HTTPS, cabeceras, login PKCE en Keycloak, `iss`, 401 sin
# token y 403 del WAF ante SQLi/XSS.
k8s-edge-test:
	bash deploy/k8s/scripts/edge-check.sh

# Observabilidad: todos los targets en up, scrapes HTTPS con la CA, reglas, dashboards con datos
# tras una compra y /metrics cerrado desde fuera.
k8s-monitor-test:
	bash deploy/k8s/scripts/monitor-check.sh

# Escala Payment a 0 y espera ServiceDown en Prometheus y en alert-logger (unos 2 minutos).
k8s-alert-test:
	bash deploy/k8s/scripts/monitor-check.sh alert

# Grafana y Prometheus no se publican: se abren con un port-forward a 127.0.0.1 (Ctrl+C lo cierra).
k8s-grafana:
	@echo "Grafana en http://localhost:$(or $(GRAFANA_PORT),3300) (usuario y contraseña: Secret grafana-admin, ver docs/kubernetes.md)"
	kubectl --context k3d-$(or $(K8S_CLUSTER),techstore) -n monitoring port-forward svc/kps-grafana $(or $(GRAFANA_PORT),3300):80

k8s-prometheus:
	kubectl --context k3d-$(or $(K8S_CLUSTER),techstore) -n monitoring port-forward svc/kps-prometheus $(or $(PROMETHEUS_PORT),9090):9090

# Seguridad del clúster: Pod Security, contenedores sin root, imágenes sin :latest, permisos de
# las ServiceAccounts, NetworkPolicies probadas con pods temporales y Secrets fuera de repo y logs.
k8s-security-check:
	bash deploy/k8s/scripts/security-check.sh

# Regenera las NetworkPolicies desde la matriz de flujos (deploy/k8s/tools/netpol.py).
k8s-netpol:
	python deploy/k8s/tools/netpol.py

# Escanea con Trivy las imágenes propias y las de terceros (vulnerabilidades HIGH y CRITICAL).
k8s-scan:
	bash deploy/k8s/scripts/scan.sh

# --- Demos de escalado y resiliencia (overlay dev). Ver docs/kubernetes.md.
# Carga con k6 sobre POST /api/orders y evolución de las réplicas de los HPA (unos 10 minutos).
# Variables: RATE (pedidos/s, 15) y DURATION (3m).
k8s-demo-hpa:
	bash deploy/k8s/scripts/demo.sh hpa

# Versión nueva de un servicio (K8S_DEMO_SERVICE, por defecto order) y rollback, con compras
# continuas: falla si alguna compra da error.
k8s-demo-rollout:
	bash deploy/k8s/scripts/demo.sh rollout

# Detiene un nodo agent (K8S_DEMO_NODE para elegirlo), compra en bucle, muestra los pods
# reprogramados y vuelve a iniciar el nodo.
k8s-demo-failover:
	bash deploy/k8s/scripts/demo.sh failover

# Validación estática de los manifiestos, sin clúster: kustomize build de cada overlay,
# kubeconform (esquemas de la API y de los CRD) y kube-linter. También corre en CI.
k8s-validate:
	bash deploy/k8s/scripts/validate.sh
