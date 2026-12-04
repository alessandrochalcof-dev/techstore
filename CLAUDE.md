# TechStore: contexto fijo del proyecto
E-commerce distribuido y orientado a eventos para el curso "Desarrollo de Aplicaciones Web". Debe cubrir: microfrontends, API Gateway, backend en Go y NestJS, Event Bus, REST vs gRPC, JWT/Guards, PostgreSQL con BD por servicio.

## Stack (no cambiar sin avisarme)
- Monorepo pnpm workspaces + Turborepo. Todo se levanta con `docker compose up`; Makefile con up, down, test, seed, logs.
- Frontend: React 18 + TypeScript + Webpack 5 Module Federation. Shell (host, :3000) + remotes Catálogo (:3001), Carrito (:3002), Pedidos (:3003). React Router, TanStack Query, Zustand (solo sesión en el Shell), Tailwind.
- API Gateway: Kong DB-less (`gateway/kong.yml`), puerto 8000. Plugins: jwt, rate-limiting, cors, correlation-id, request-size-limiting, prometheus.
- NestJS: auth, order, payment, notification. Go: catalog (REST) e inventory (gRPC + consumer).
- Event Bus: RabbitMQ, exchange topic `techstore.events`, colas durables, reintentos con backoff y DLQ.
- Datos: PostgreSQL 16, una BD por servicio (auth_db, catalog_db, orders_db, inventory_db, payments_db), con migraciones. Redis para caché.

## Estructura
apps/ (shell, mfe-catalog, mfe-cart, mfe-orders) · services/ (auth, catalog, inventory, order, payment, notification) · gateway/ · packages/ (contracts, ui) · infra/ · docs/

## Eventos (routing keys)
order.created, stock.reserved, stock.failed, payment.approved, payment.failed, order.confirmed, order.cancelled. Esquemas versionados en packages/contracts. Consumers idempotentes.

## Flujo "Comprar" (saga)
POST /api/orders (JWT, vía Kong) → Order valida DTO, consulta stock por gRPC, guarda PENDING, publica order.created (patrón Outbox) y responde 201 → Inventory reserva y publica stock.reserved → Payment cobra (simulado) y publica payment.approved → Order pasa a CONFIRMED y publica order.confirmed → Notification avisa por SSE. Si falla stock o pago: se libera stock, el pedido pasa a CANCELLED y se notifica.

## Reglas de trabajo
- Trabajo por fases. Al terminar cada una: levantar servicios, correr pruebas, arreglar errores, hacer commit y reportarme en máximo 10 líneas. No avances a la siguiente fase sin que yo lo pida.
- Sin TODOs ni código de relleno. Lo simulado (pagos, correo) se documenta en el README.
- Secretos solo por variables de entorno (.env.example). Logs JSON con correlation-id. Cada servicio tiene /health.
- Decisiones no definidas: elige la opción estándar y anótala en docs/decisiones.md.
