# TechStore: contexto fijo del proyecto
E-commerce distribuido y orientado a eventos para el curso "Desarrollo de Aplicaciones Web". Debe cubrir: microfrontends, API Gateway, backend en Go y NestJS, Event Bus, REST vs gRPC, JWT/Guards, PostgreSQL con BD por servicio, y seguridad de punta a punta (Keycloak/OIDC, WAF, TLS).

## Stack (no cambiar sin avisarme)
- Monorepo pnpm workspaces + Turborepo. Todo se levanta con `docker compose up`; Makefile con up, down, test, seed, logs.
- Frontend: React 18 + TypeScript + Webpack 5 Module Federation. Shell (host, :3000) + remotes Catálogo (:3001), Carrito (:3002), Pedidos (:3003). React Router, TanStack Query, Zustand (solo sesión en el Shell), Tailwind.
- Identidad: Keycloak (OIDC), realm `techstore`, tokens RS256 firmados con la clave del realm (JWKS). Cliente público `techstore-web` (Authorization Code + PKCE). Roles `admin` y `customer`. Configuración en `infra/keycloak` (realm importado).
- WAF: ModSecurity + OWASP CRS delante de Kong (`infra/waf`); es el único punto de entrada público.
- API Gateway: Kong DB-less (`gateway/kong.yml`), detrás del WAF. Plugins: jwt (RS256, clave pública de Keycloak), rate-limiting, cors, correlation-id, request-size-limiting, prometheus.
- TLS en todos los saltos: navegador→WAF→Kong→servicios→RabbitMQ/PostgreSQL, y gRPC con TLS. Certificados de desarrollo en `infra/certs` (CA propia; claves privadas nunca en el repo).
- NestJS: order, payment, notification. (services/auth y auth_db quedan eliminados: los reemplaza Keycloak.) Go: catalog (REST) e inventory (gRPC + consumer).
- Event Bus: RabbitMQ, exchange topic `techstore.events`, colas durables, reintentos con backoff y DLQ.
- Datos: PostgreSQL 16, una BD por servicio (catalog_db, orders_db, inventory_db, payments_db; Keycloak usa la suya propia), con migraciones. Redis para caché.

## Estructura
apps/ (shell, mfe-catalog, mfe-cart, mfe-orders) · services/ (catalog, inventory, order, payment, notification) · gateway/ · packages/ (contracts, ui) · infra/ (keycloak, waf, certs, …) · docs/

## Eventos (routing keys)
order.created, stock.reserved, stock.failed, payment.approved, payment.failed, order.confirmed, order.cancelled. Esquemas versionados en packages/contracts. Consumers idempotentes.

## Flujo "Comprar" (saga)
POST /api/orders (JWT de Keycloak, vía WAF y Kong) → Order valida DTO, consulta stock por gRPC, guarda PENDING, publica order.created (patrón Outbox) y responde 201 → Inventory reserva y publica stock.reserved → Payment cobra (simulado) y publica payment.approved → Order pasa a CONFIRMED y publica order.confirmed → Notification avisa por SSE. Si falla stock o pago: se libera stock, el pedido pasa a CANCELLED y se notifica.

## Seguridad (flujo)
React → [TLS] → WAF → [TLS] → Kong (valida JWT RS256) → [TLS] → NestJS/Go (Guards validan JWT con la JWKS de Keycloak) → [TLS] → RabbitMQ / PostgreSQL. React obtiene el token de Keycloak por OIDC (Authorization Code + PKCE, cliente público `techstore-web`). Los servicios nunca confían solo en el gateway: validan el token también (defensa en profundidad).

## Reglas de trabajo
- Trabajo por fases. Al terminar cada una: levantar servicios, correr pruebas, arreglar errores, hacer commit y reportarme en máximo 10 líneas. No avances a la siguiente fase sin que yo lo pida.
- Sin TODOs ni código de relleno. Lo simulado (pagos, correo) se documenta en el README.
- Secretos solo por variables de entorno (.env.example). Logs JSON con correlation-id. Cada servicio tiene /health.
- Decisiones no definidas: elige la opción estándar y anótala en docs/decisiones.md.

## Observabilidad (Prometheus)
Prometheus scrapea por la red interna y con TLS (ca_file) todos los componentes: servicios NestJS y Go, Kong, Keycloak, RabbitMQ, PostgreSQL, Redis, WAF y contenedores. /metrics NUNCA es accesible desde afuera. Alertmanager con reglas de alerta. Grafana con dashboards provisionados. Las peticiones HTTP se etiquetan con `client_platform` (web | android | ios | unknown) a partir de la cabecera `X-Client-Platform`.

## App móvil
apps/mobile: React Native + Expo + TypeScript (Expo Router, TanStack Query, Zustand, expo-secure-store, expo-auth-session, expo-dev-client, react-native-sse). Es un cliente más de la misma API (WAF → Kong → servicios). Login por Keycloak (cliente público `techstore-mobile`, Authorization Code + PKCE, redirect `techstore://auth/callback`). Debe correr en un celular Android físico (USB con `adb reverse`) y en el simulador de iOS.

## Kubernetes
Complemento de Docker Compose: Compose se queda para desarrollo; Kubernetes es el destino de despliegue.
- Clúster local k3d: 1 server + 2 agents (3 nodos).
- Manifiestos propios con Kustomize en `deploy/k8s`: `base` y overlays `dev` (réplicas y observabilidad completas) y `lite` (réplicas en 1, sin observabilidad pesada: sin kube-prometheus-stack, Jaeger ni cAdvisor; metrics-server se mantiene para el HPA).
- Helm solo para cert-manager y kube-prometheus-stack.
- Entrada: Ingress de k3s (Traefik) → WAF → Kong. Kong, WAF y Keycloak como Deployments.
- Postgres, RabbitMQ y Redis como StatefulSets con volúmenes persistentes.
- Secretos generados en el despliegue y nunca commiteados.
- NetworkPolicies (denegar por defecto y abrir solo lo necesario), Pod Security Standards y RBAC mínimos.
- HPA con metrics-server; demo de caída de un nodo (los pods se reprograman en los nodos restantes).
