# TechStore

E-commerce distribuido y orientado a eventos (curso "Desarrollo de Aplicaciones Web").
Contexto completo y reglas del proyecto: [CLAUDE.md](CLAUDE.md). Decisiones: [docs/decisiones.md](docs/decisiones.md).
Seguridad: [docs/seguridad.md](docs/seguridad.md). Reporte final (requisitos → dónde se cumplen): [docs/reporte-final.md](docs/reporte-final.md).

## Requisitos

- Docker con Compose v2.20+ (unos 8 GB de RAM libres para los ~20 contenedores)
- Node.js 22 y pnpm 10 (`corepack enable`), Go 1.26 solo para las pruebas de los servicios Go
- make

## Arranque

```bash
cp .env.example .env   # ajusta las contraseñas
make certs             # CA local + un certificado por componente (infra/certs, no se versiona)
make up                # construye y levanta todo; espera a que cada servicio esté sano
make seed              # 30 productos y su stock (idempotente); los usuarios vienen del realm de Keycloak
```

1. Importa `infra/certs/ca.crt` como **CA de confianza** en tu navegador o sistema (solo
   desarrollo; sin ella el navegador mostrará el aviso de certificado).
2. Abre **https://localhost** (http://localhost redirige) e inicia sesión con un usuario de
   prueba: el login y el registro ocurren en Keycloak (https://localhost:8180).

`make up` también genera los certificados si faltan.
`docker compose up` desde la raíz también funciona (incluye `infra/docker-compose.yml`).
Para empezar de cero (borra BD, colas y Grafana): `make clean && make up && make seed`.
Si actualizas desde una versión anterior, ejecuta `make certs` (genera los certificados de los
exporters) y `make down && make up` para que el WAF, RabbitMQ y Prometheus relean su
configuración.

> **Migración a Keycloak (una sola vez)**: la base `auth_db` se reemplazó por `keycloak_db`, y
> `infra/postgres/init-databases.sh` solo se ejecuta cuando el volumen de Postgres está vacío.
> Si ya tenías el stack levantado, borra los volúmenes una vez: `make clean` (equivale a
> `docker compose down -v`; `make down -v` no sirve porque make toma `-v` como `--version`) y
> luego `make up && make seed`.

### Arranque en Windows (Git Bash, sin `make`)

Probado con Git Bash y Docker Desktop. El repositorio fuerza fin de línea LF con
`.gitattributes`, así que los scripts `.sh` funcionan en los contenedores aunque se clone en
Windows. Ejecuta cada comando desde la carpeta del proyecto:

```bash
cp .env.example .env
# Certificados: el openssl de Git Bash puede fallar, así que se generan dentro de un contenedor.
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W)/infra/certs:/certs" alpine:3.20 sh -c "apk add -q bash openssl && bash /certs/generate.sh"
docker compose --env-file .env -f infra/docker-compose.yml up -d --build --wait
MSYS_NO_PATHCONV=1 docker compose --env-file .env -f infra/docker-compose.yml exec -T catalog /catalog seed
MSYS_NO_PATHCONV=1 docker compose --env-file .env -f infra/docker-compose.yml exec -T inventory /inventory seed
```

- `MSYS_NO_PATHCONV=1` evita que Git Bash convierta las rutas que empiezan por `/`.
- Genera los certificados **antes** del primer `up`. Si Docker arranca sin ellos, crea carpetas
  vacías en su lugar (por ejemplo, `infra/certs/ca.crt/`) y PostgreSQL termina con código 1.
  El script elimina esas carpetas, así que basta con volver a ejecutarlo.
- Para empezar de cero, sustituye `make clean` por
  `docker compose --env-file .env -f infra/docker-compose.yml down -v`.
- Si al iniciar sesión aparece "No se pudo contactar con Keycloak: Failed to fetch", el
  navegador aún no confía en el certificado de `https://localhost:8180`. Instala
  `infra/certs/ca.crt` en **Entidades de certificación raíz de confianza** (doble clic →
  Instalar certificado) o, como mínimo, abre esa URL una vez y acepta el aviso.

### Usuarios de prueba (realm `techstore` de Keycloak)

| Rol      | Email                   | Contraseña (`.env.example`) |
| -------- | ----------------------- | --------------------------- |
| admin    | `admin@techstore.dev`   | `change_me_admin`           |
| customer | `cliente@techstore.dev` | `change_me_cliente`         |

Los crea Keycloak al importar `infra/keycloak/realm-techstore.json` con `ADMIN_*` y `CUSTOMER_*` del `.env`. Pagos de prueba: `tok_visa` aprueba,
`tok_chargeDeclined` y `tok_insufficientFunds` rechazan (en el checkout, «Visa de prueba» /
«Tarjeta rechazada»). La _PlayStation 5 Slim_ tiene 1 unidad para provocar el caso CANCELLED.

### Login con Google (opcional, prueba manual)

Keycloak actúa de intermediario (_identity brokering_): React, Kong y los servicios no cambian.
Las E2E siguen usando cuentas locales.

1. En [Google Cloud Console](https://console.cloud.google.com) crea un proyecto y configura la
   pantalla de consentimiento: tipo **Externo**, modo **Prueba**, con tu correo como usuario
   de prueba.
2. En **Clientes → Crear cliente** (tipo **Aplicación web**), agrega este URI de
   redireccionamiento autorizado:

   ```
   https://localhost:8180/realms/techstore/broker/google/endpoint
   ```

   (en general, `${KEYCLOAK_PUBLIC_URL}/realms/techstore/broker/google/endpoint`).

3. En tu `.env`, que nunca se versiona, pon `GOOGLE_LOGIN_ENABLED=true` y los valores de
   `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`.
4. El realm se importa solo cuando se crea `keycloak_db`. Si el stack ya existía, ejecuta
   `make clean && make up && make seed`.
5. Abre https://localhost, pulsa **Iniciar sesión** y luego **Google**, y elige tu cuenta.
   Volverás a la tienda con sesión iniciada y rol `customer`.
6. Para comprobarlo, entra en **Mi cuenta** (la muestra `/api/auth/me` a través de Kong) y haz
   una compra: debe pasar a CONFIRMED en vivo.

Si tu correo de Google ya era una cuenta local, se vincula a esa misma cuenta: conservas tu
usuario, tu `sub` y tus pedidos. Los correos que Google no marca como verificados se rechazan.

Si Google responde **Error 401: invalid_client**, revisa que `GOOGLE_CLIENT_ID` sea solo el ID
(`<números>-<letras>.apps.googleusercontent.com`), sin `http://`, sin `/` final, sin comillas
ni espacios. Comprueba qué valor recibió Keycloak con
`docker compose --env-file .env -f infra/docker-compose.yml exec keycloak printenv GOOGLE_CLIENT_ID`.
Después de cambiar `.env`, recrea el stack con `make clean && make up && make seed`.
Si el secreto llega a publicarse, rótalo en Google Cloud: agrega uno nuevo y elimina el anterior.

### URLs

| Servicio                     | URL / puerto                                                               |
| ---------------------------- | -------------------------------------------------------------------------- |
| **Tienda (Shell) — vía WAF** | https://localhost (http://localhost redirige)                              |
| Remotes (mismo origen)       | https://localhost/mfe/catalog · /mfe/cart · /mfe/orders (`remoteEntry.js`) |
| **API (WAF → Kong)**         | https://localhost/api · gRPC con TLS `localhost:443`                       |
| Keycloak (OIDC)              | https://localhost:8180 · consola `/admin` (`KEYCLOAK_ADMIN*` del `.env`)   |
| **Grafana** (solo loopback)  | http://127.0.0.1:3300 (`GRAFANA_ADMIN_*` del `.env`)                       |
| **Jaeger** (solo loopback)   | http://127.0.0.1:16686                                                     |
| Prometheus (solo loopback)   | http://127.0.0.1:9090                                                      |
| Alertmanager (solo loopback) | https://127.0.0.1:9093                                                     |

Solo el WAF (80/443) y Keycloak (8180) se publican. Kong, los microservicios, las SPAs,
PostgreSQL, RabbitMQ y Redis viven solo en la red de Docker (para inspeccionarlos:
`docker compose exec …`, p. ej. `rabbitmqctl list_queues` en `rabbitmq`). Las herramientas de
observabilidad escuchan solo en `127.0.0.1`. Seguridad por capas: [docs/seguridad.md](docs/seguridad.md).
Arquitectura,
secuencia de «Comprar», eventos y datos: [docs/arquitectura.md](docs/arquitectura.md).

## Identidad: Keycloak (OIDC)

Keycloak reemplaza al Auth Service propio. Al arrancar importa el realm `techstore`
(`infra/keycloak/realm-techstore.json`): roles `customer` (por defecto, también en el registro) y
`admin`, registro habilitado con el email como usuario, tokens **RS256** con audiencia
`techstore-api` y dos clientes:

- `techstore-web`: público, Authorization Code + PKCE (S256), redirecciones al Shell.
- `techstore-tests`: confidencial y con _password grant_, **solo** para pruebas automáticas y k6
  (secreto `KEYCLOAK_TESTS_CLIENT_SECRET`).

```bash
set -a; . ./.env; set +a
export CURL_CA_BUNDLE=$PWD/infra/certs/ca.crt   # curl confía en la CA local (Kong y Keycloak por HTTPS)
TOKEN=$(curl -s https://localhost:8180/realms/techstore/protocol/openid-connect/token \
  -d grant_type=password -d client_id=techstore-tests -d client_secret=$KEYCLOAK_TESTS_CLIENT_SECRET \
  -d username=$CUSTOMER_EMAIL -d password=$CUSTOMER_PASSWORD -d scope=openid | jq -r .access_token)
curl https://localhost/api/auth/me -H "Authorization: Bearer $TOKEN"   # 200: perfil (userinfo de Keycloak)
curl -i https://localhost/api/auth/me                                    # 401 (lo corta Kong)
```

- `iss` es siempre `KEYCLOAK_PUBLIC_URL/realms/techstore` (hostname fijo), tanto para el navegador
  como para los servicios, que leen la JWKS por la red interna (`http://keycloak:8080`).
- Kong valida firma RS256, `iss` (consumer) y `exp` con la clave pública del realm, que su
  entrypoint descarga de Keycloak al arrancar. Si se rota la clave del realm, reinicia Kong.
- `packages/auth-nest` (`KeycloakAuthModule`, `JwtAuthGuard`, `RolesGuard`, `@Roles`)
  y `packages/auth-go` (`Validator.Require(roles...)`) validan el token en
  los servicios contra la JWKS (firma, `iss`, `aud`, `exp`, roles de `realm_access`).
- **Usuario = `sub` de Keycloak**: `orders.user_id`, `payments.user_id`, el `userId` de los eventos
  y el stream SSE usan el `sub` del token. Los usuarios de prueba tienen `sub` fijos en el realm
  (`a0000000-…-0001` admin, `c0000000-…-0001` cliente), así que no cambian al recrear Keycloak.
  Los pedidos creados con el Auth Service anterior no se migran: tras actualizar, reinicia las
  bases con `make clean && make up && make seed`.
- Inventory exige el token también en gRPC (`authorization: Bearer …` en los metadatos): Order
  reenvía el del usuario y Kong valida la ruta gRPC pública `CheckStock`.
- Pruebas: las unitarias y de integración firman tokens RS256 con una llave de test y su JWKS local
  (`@techstore/auth-nest/testing`, `authgo/authtest`); las e2e piden tokens reales a Keycloak con
  el cliente `techstore-tests`.
- **Login en el navegador**: el Shell usa `oidc-client-ts` (Authorization Code + PKCE, cliente
  público `techstore-web`). `/login` y `/register` redirigen a los formularios de Keycloak: React
  nunca ve la contraseña. El token vive **solo en memoria**, se renueva en silencio
  (`/auth/silent-callback`, iframe con la sesión de Keycloak) y al recargar la página se recupera
  con un `signinSilent`. Los remotes lo leen del store de sesión (`@techstore/session`).

## TLS interno (CA de desarrollo)

`make certs` crea una CA local (`infra/certs/ca.crt`) y un certificado por componente (SAN: nombre
del servicio y `localhost`). Las llaves privadas no se versionan. Cada contenedor que abre una
conexión TLS monta solo `ca.crt` en `/etc/techstore/tls/ca.crt` (Node: `NODE_EXTRA_CA_CERTS`).
Nunca se desactiva la verificación (`rejectUnauthorized: false`, `InsecureSkipVerify`).

| Salto                                  | Cómo                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Servicios / Keycloak → PostgreSQL      | `ssl=on` (TLS ≥ 1.2); `pg_hba.conf` rechaza toda conexión TCP sin TLS (`hostnossl … reject`). Clientes con `sslmode=verify-full` (`DB_SSLMODE`, `DB_SSLROOTCERT`; JDBC de Keycloak igual).                                                                                                                                                                                                                                                      |
| Servicios → RabbitMQ                   | Solo listener `amqps` en 5671 (TLS 1.2/1.3); el TCP en claro (5672) está desactivado. Node (amqplib) valida con `NODE_EXTRA_CA_CERTS` y el nombre del host; Go (amqp091) con `SSL_CERT_FILE`.                                                                                                                                                                                                                                                   |
| Order / Kong → Inventory (gRPC)        | Inventory solo sirve gRPC con TLS (`GRPC_TLS_CERT`/`GRPC_TLS_KEY`, obligatorios). Order usa `credentials.createSsl` con `INVENTORY_GRPC_CA` (valida CA y nombre `inventory`). Kong (`grpcs://`) valida con `grpc_ssl_verify` + `grpc_ssl_trusted_certificate` (Kong OSS no admite `tls_verify` en gRPC).                                                                                                                                        |
| Kong → servicios (HTTPS)               | Catalog, Order, Payment y Notification solo sirven HTTPS (`TLS_CERT`/`TLS_KEY`, obligatorios). Kong usa `https://` con `tls_verify` y la CA como `ca_certificate` (valida cadena y nombre). Order/Inventory → Catalog, Prometheus (`tls_config` con `server_name`) y los healthchecks (`https://localhost`) también validan la CA. Sin mTLS (ver decisiones).                                                                                   |
| Navegador / clientes → Kong y Keycloak | Kong solo escucha TLS (8000 REST, 9080 gRPC; certificado `kong`). Keycloak solo HTTPS (8443, publicado en 8180; su `/health` de gestión, 9000, queda en HTTP interno). `iss` = `https://localhost:8180/realms/techstore` para navegador y servicios (hostname fijo); los servicios leen la JWKS por `https://keycloak:8443`. Kong descarga la clave del realm con `openssl s_client` validando CA y nombre, y valida el upstream de `userinfo`. |
| Navegador → WAF → Kong / SPAs          | El WAF (único punto público, 443; 80 redirige) termina el TLS del navegador y reenvía por HTTPS validando la CA y el nombre (`proxy_ssl_verify`). Kong ya no se publica. Detalle de capas, exclusiones y rotación: [docs/seguridad.md](docs/seguridad.md).                                                                                                                                                                                      |

El navegador debe confiar en `infra/certs/ca.crt` (impórtala como CA de confianza en el sistema o en el
navegador para desarrollo). Las e2e de Playwright fijan solo las claves públicas (SPKI) de los
certificados de Kong y Keycloak, y Node usa `NODE_EXTRA_CA_CERTS` (lo exporta `make e2e`).

Comprobación: `pnpm --filter @techstore/e2e e2e:tls` (con la CA conecta; sin TLS o con otra CA,
falla), `SELECT ssl, version FROM pg_stat_ssl` en Postgres y `rabbitmqctl list_connections name ssl
ssl_protocol` en RabbitMQ.

## Catálogo vía Kong

```bash
curl 'https://localhost/api/products?page=1&pageSize=12'          # listado paginado (público)
curl 'https://localhost/api/products?q=sony&category=audio'        # búsqueda por texto + categoría
curl https://localhost/api/products/categories                     # categorías disponibles
curl https://localhost/api/products/<id>                           # detalle
curl -X POST https://localhost/api/products -H "Authorization: Bearer <token admin>" \
  -H 'Content-Type: application/json' \
  -d '{"sku":"ACC-001","name":"Cable USB-C","category":"accesorios","brand":"Anker","priceCents":1299}'
```

- Crear, editar (`PUT`) y borrar exige JWT (Kong → **401** sin token) y rol `admin` (servicio → **403** para clientes).
- Listados y detalle se cachean en Redis; cualquier escritura los invalida.
- `make seed` crea 30 productos y su stock (idempotente).
- Si cambias `gateway/kong.yml`: `docker compose --env-file .env -f infra/docker-compose.yml restart kong`.

## Pedidos y saga (Order + Inventory)

```bash
TOKEN=<accessToken del cliente>
curl -X POST https://localhost/api/orders -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"items":[{"productId":"<id>","quantity":1}],
  "shippingAddress":{"fullName":"Ana","line1":"Av. 1","city":"Lima","phone":"987654321"}}'  # 201 PENDING
curl https://localhost/api/orders -H "Authorization: Bearer $TOKEN"          # solo mis pedidos
curl https://localhost/api/orders/<id> -H "Authorization: Bearer $TOKEN"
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
curl -N https://localhost/api/notifications/stream -H "Authorization: Bearer $TOKEN"
```

El token va **solo en la cabecera** `Authorization` (Kong y Notification rechazan `?access_token=`,
que quedaría en logs e historial). Como `EventSource` no admite cabeceras, `mfe-orders` usa
`@microsoft/fetch-event-source`, que reconecta con backoff y renueva el token ante un 401.

Eventos: `connected`, `order-status` (`{orderId, status, reason?}`) y `heartbeat` cada 15 s.

Cada cola tiene `.retry.1..3` (1 s, 5 s, 25 s) y `.dlq`. Para ver los eventos: RabbitMQ Management → Queues.
Tras `make seed`, la _PlayStation 5 Slim_ tiene 1 unidad: dos pedidos simultáneos muestran el caso CANCELLED.

### gRPC vía Kong (demostración REST vs gRPC)

```bash
grpcurl -cacert infra/certs/ca.crt -import-path packages/contracts/proto -proto inventory.proto \
  -d '{"items":[{"product_id":"<id>","quantity":2}]}' \
  localhost:443 techstore.inventory.v1.InventoryService/CheckStock
```

El WAF reenvía a Kong solo la ruta de `CheckStock` (gRPC por TLS, HTTP/2 en 443); `ReserveStock`/`ReleaseStock` son internos.

## Frontend: microfrontends (Module Federation)

Abre https://localhost. El **Shell** (host) tiene el layout, la navegación, el login OIDC con
Keycloak y la sesión (Zustand, token solo en memoria). Su cliente HTTP solo habla con Kong
(`:8000`): ante un 401 renueva el token en silencio con Keycloak (una sola renovación aunque fallen
varias peticiones a la vez), reintenta una vez y, si no puede, cierra la sesión.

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

Prometheus, Alertmanager (con `alert-logger`), Grafana, los exporters y cAdvisor se levantan con el
resto del stack (`make up`); no hay un paso aparte. Para comprobarlos:

```bash
make prom-check && make metrics-check && make metrics-e2e
```

Para levantar solo esa parte (con el stack ya construido):
`docker compose up -d prometheus alertmanager alert-logger grafana`.

| Herramienta        | URL                                                                       | Qué muestra                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Grafana            | http://127.0.0.1:3300                                                     | Carpeta **TechStore**: visión general (inicio), RED por servicio y plataforma, Negocio, Infraestructura y Seguridad. Usuario `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` del `.env` |
| Jaeger             | http://127.0.0.1:16686                                                    | Trazas distribuidas (OpenTelemetry)                                                                                                                                                     |
| Alertmanager       | https://127.0.0.1:9093                                                    | Alertas activas, agrupadas e inhibidas; cada notificación va a `alert-logger` (`docker compose logs alert-logger`)                                                                      |
| Prometheus         | http://127.0.0.1:9090                                                     | Métricas en bruto y estado de los targets (`/targets`); `make metrics-check` falla si alguno no está `up`                                                                               |
| RabbitMQ (gestión) | solo red interna (`docker compose exec rabbitmq rabbitmqctl list_queues`) | Colas, DLQ y mensajes                                                                                                                                                                   |

- **Logs**: todos en JSON por stdout (`make logs`). Cada línea lleva `correlationId` (lo genera
  Kong en `X-Correlation-ID` y viaja en los metadatos gRPC y en las cabeceras de RabbitMQ) y
  `trace_id`/`span_id`, para saltar del log a la traza. Kong registra sus accesos en JSON con el
  plugin `file-log`, sin el JWT (ni la cabecera `Authorization` ni `?access_token=`).
- **Métricas, alertas y dashboards**: los detalles están en
  [docs/observabilidad.md](docs/observabilidad.md):
  - métricas RED por servicio y por `client_platform` (cabecera `X-Client-Platform`, con lista
    cerrada `web`, `android`, `ios` y `unknown`);
  - métricas de negocio: pedidos, pagos, reservas, eventos y el tiempo de PENDING a CONFIRMED;
  - 11 alertas en Alertmanager, que llegan a `alert-logger` (el correo está simulado);
  - 4 dashboards provisionados;
  - 10 consultas PromQL de ejemplo.
- **Scraping** (`infra/prometheus/prometheus.yml`): un job por componente por la red
  interna. Son 16 targets:
  - Servicios: order, payment, notification, catalog e inventory.
  - Kong, a través de su Status API.
  - Keycloak (`KC_METRICS_ENABLED`).
  - RabbitMQ: un job con las métricas generales y otro con las de cada cola.
  - PostgreSQL y Redis, con `postgres-exporter` y `redis-exporter`.
  - El WAF, con `nginx-prometheus-exporter` sobre un `stub_status` interno, y sus respuestas
    (bloqueos 403/405/413) con `waf-log-exporter`.
  - Alertmanager.
  - Los contenedores, con cAdvisor.
  - El propio Prometheus.

  Todo endpoint HTTPS se valida con la CA local (`ca_file`), sin `insecure_skip_verify`. Solo
  quedan en HTTP, y solo dentro de la red de Docker, la interfaz de gestión de Keycloak y
  cAdvisor (decisión 103).

- **/metrics nunca es público**: el WAF responde 404 a cualquier ruta que sea o termine en
  `/metrics`, y Kong hace lo mismo con una ruta regex de alta prioridad (defensa en profundidad).
  Los puertos de los exporters no se publican. Prometheus (9090) y Grafana (3300) solo escuchan
  en `127.0.0.1` del equipo de desarrollo (decisión 104). Lo comprueban `make security` y
  `make metrics-check`.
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

| Comando                       | Qué hace                                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `make certs`                  | Crea la CA local y los certificados que falten o caduquen (idempotente)                                          |
| `make up`                     | Construye y levanta todo el stack y espera a que esté sano                                                       |
| `make down`                   | Detiene los contenedores (conserva volúmenes)                                                                    |
| `make clean`                  | `docker compose down -v`: borra también los volúmenes (`make down -v` no sirve: make toma `-v` como `--version`) |
| `make seed`                   | 30 productos y su stock (idempotente); los usuarios vienen del realm                                             |
| `make test`                   | Unitarias + contrato + integración + e2e; requiere `make up` y `make seed`                                       |
| `make e2e`                    | Solo las e2e contra el stack levantado (incluye las de seguridad)                                                |
| `make security`               | Solo las pruebas de seguridad (WAF, HTTPS, JWT, puertos, TLS)                                                    |
| `make load`                   | Prueba de carga k6 sobre `POST /api/orders`                                                                      |
| `make prom-check`             | `promtool check config`, `promtool check rules` y `amtool check-config` (también en CI)                          |
| `make metrics-e2e`            | Compra y comprueba que los contadores de negocio y los paneles de Grafana tienen datos                           |
| `make alert-test`             | Detiene Inventory y verifica ServiceDown en Alertmanager y en alert-logger (unos 2 min)                          |
| `make metrics-check`          | Consulta `/api/v1/targets` de Prometheus y falla si algún target no está `up` (espera hasta 90 s)                |
| `make logs`                   | Sigue los logs de todos los contenedores                                                                         |
| `make mobile-check`           | App móvil: ESLint, Prettier, typecheck y Jest (también dentro de `make test`)                                    |
| `make mobile-e2e`             | Flujo de la app contra el stack como Android: login PKCE, compra en vivo y `client_platform="android"`           |
| `make mobile-e2e-ios`         | Lo mismo identificándose como iOS (`client_platform="ios"`)                                                      |
| `make mobile-android-reverse` | Puertos del celular Android (USB) → WAF, Keycloak y Metro del PC                                                 |

Las bases se crean con `infra/postgres/init-databases.sh` solo cuando el volumen está vacío.

## Pruebas

| Nivel       | Qué cubre                                                                                                                                                                                                                                                                                                             | Cómo                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Unitarias   | Servicios, guards, saga, reintentos/DLQ, métricas, frontend (Vitest/Jest/`go test`)                                                                                                                                                                                                                                   | `pnpm test`                                                                 |
| Contrato    | Esquemas de eventos de `packages/contracts`: cada consumer (Order, Payment, Notification y el de Go en Inventory) acepta los ejemplos publicados y rechaza como error permanente los que rompen el contrato; los producers (Order, Inventory) emiten eventos válidos                                                  | dentro de `pnpm test`                                                       |
| Integración | Cada servicio con su Postgres/RabbitMQ/Redis reales (Testcontainers)                                                                                                                                                                                                                                                  | `pnpm --filter @techstore/<svc> test:integration`                           |
| E2E         | Saga vía WAF y Kong; login y registro en Keycloak (Playwright); observabilidad (traza única, métricas, logs); navegador con Playwright: registro → compra CONFIRMED, stock insuficiente → CANCELLED, remotes caídos (catálogo, carrito, pedidos) sin tumbar el resto                                                  | `make e2e`                                                                  |
| Seguridad   | `security.e2e.mjs`: SQLi/XSS → 403 del WAF, métodos no usados → 405, cuerpo > 1 MiB → 413, HTTP → HTTPS, cabeceras (HSTS, CSP…), token expirado/manipulado/otra clave/otro realm → 401, ningún puerto interno abierto. `tls.e2e.mjs`: Postgres, RabbitMQ, gRPC y HTTPS internos rechazan clientes sin la CA o sin TLS | `make security`                                                             |
| Móvil       | Jest + Testing Library (sesión, cliente HTTP con renovación, carrito, pantallas, config de Android/iOS); e2e de la API como Android e iOS; Maestro en el celular (`apps/mobile/.maestro`)                                                                                                                             | `make mobile-check`, `make mobile-e2e`, `maestro test apps/mobile/.maestro` |
| Carga       | k6 sobre `POST /api/orders` (umbrales: p95 < 500 ms, sin 5xx)                                                                                                                                                                                                                                                         | `make load`                                                                 |

- Playwright: la primera vez, `pnpm --filter @techstore/e2e exec playwright install chromium`.
- Contratos para otros lenguajes: `pnpm --filter @techstore/contracts export` regenera
  `packages/contracts/schemas/*.json` (JSON Schema) y `fixtures/`; la prueba de contrato falla si
  quedan desactualizados respecto a los esquemas Zod.
- **CI** (`.github/workflows/ci.yml`): lint + tipos + formato, unitarias y de contrato,
  integración por servicio (matriz), build de las imágenes (caché de buildx) y, si todo pasa,
  `make certs`, el stack completo, las pruebas de seguridad, las E2E (login por Keycloak) y una
  carga corta de k6. El job `prometheus` valida la configuración con `promtool` y `amtool`.
- **CI móvil** (`.github/workflows/mobile.yml`): lint, typecheck y Jest de la app y el APK de debug
  (`./gradlew assembleDebug`) como artefacto. iOS no se compila en CI (requiere runner macOS).

### Carga con k6 y escalado horizontal

```bash
make load                              # 4 pedidos/s durante 1 min (RATE=… DURATION=…)
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait --scale order=3
make load RATE=4 DURATION=2m
```

- k6 corre en un contenedor (`grafana/k6`) dentro de la red del compose y en `setup()` pide un
  token a Keycloak (cliente `techstore-tests`, usuario `CUSTOMER_EMAIL` del `.env`). Por defecto paga con
  `tok_chargeDeclined`: cada pedido recorre la saga completa pero termina compensando, así que la
  prueba **no agota el stock**. `PAYMENT_TOKEN=tok_visa` para pedidos confirmados.
- Kong limita a `GLOBAL_RATE_LIMIT_PER_MINUTE` (300) por IP: con más de 5 pedidos/s llegan 429.
  Para medir más carga, sube ese valor en `.env` y recrea Kong.
- `--scale order=3` funciona sin tocar nada porque Order no publica puertos ni tiene
  `container_name`: Kong resuelve `order` por DNS de Docker y reparte entre las réplicas (TTL de
  5 s); las tres compiten por las mismas colas (consumidores competidores, un mensaje lo procesa
  una sola réplica) y el relay del Outbox usa `FOR UPDATE SKIP LOCKED`, así que ninguna publica
  dos veces el mismo evento. Lo mismo vale para payment, notification, catalog e inventory.
  Notification: el SSE de cada usuario llega a todas las réplicas porque cada una tiene su cola
  efímera propia. En Grafana, «Peticiones por servicio» suma las réplicas (Prometheus las
  descubre por DNS).

## Estructura

```
apps/       shell, mfe-catalog, mfe-cart, mfe-orders
services/   catalog, inventory, order, payment, notification
gateway/    Kong DB-less
packages/   auth-nest y auth-go (validación de tokens de Keycloak), contracts (eventos Zod + inventory.proto), nest-common (bus, outbox, guard JWT), ui, session
tests/e2e/  saga (vía Kong), observabilidad y navegador (Playwright) contra el stack
tests/load/ script k6 de POST /api/orders
.github/    CI (GitHub Actions)
infra/      docker-compose, keycloak (realm), certs (CA de desarrollo), init de Postgres, Dockerfiles comunes (NestJS y SPA), nginx y
            observabilidad (Prometheus, Grafana provisionado, plugins de RabbitMQ)
docs/       decisiones y documentación
```

## Contratos

`packages/contracts` define el sobre común de eventos (`eventId`, `type`, `version`,
`occurredAt`, `correlationId`, `payload`), un esquema Zod por routing key y versión, y
`parseEvent(routingKey, data)` para validar mensajes entrantes. Se exportan también como JSON
Schema (`schemas/`) con ejemplos válidos e inválidos (`fixtures/`) para la prueba de contrato. `proto/inventory.proto`
define `CheckStock`, `ReserveStock` y `ReleaseStock`.

## Kubernetes (k3d)

Compose es el entorno de desarrollo; Kubernetes, el destino de despliegue. El mismo sistema corre
en un clúster local de k3d (1 server + 2 agents) con las mismas imágenes y la misma configuración
de Kong, del WAF y de Keycloak. Con el stack de Compose abajo (`make down`):

```bash
make k8s-up        # clúster de 3 nodos
make k8s-build     # 9 imágenes con tag <versión>-<commit>, importadas en los nodos
make k8s-deploy    # cert-manager, Secrets, datos, Keycloak, servicios, frontends, Kong, WAF, Ingress y Prometheus
make k8s-test      # pruebas de humo y E2E de Playwright contra https://localhost
```

| Qué hay en el clúster         | Cómo                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| Entrada                       | Ingress (Traefik) → WAF (ModSecurity + CRS) → Kong → servicios, con TLS verificado en cada salto |
| Certificados                  | cert-manager con la CA de TechStore: un certificado por componente                               |
| Seguridad                     | NetworkPolicies «denegar todo» + matriz de flujos, Pod Security `restricted`, RBAC mínimo, Trivy |
| Autoescalado                  | HPA por CPU en Order, Catalog y Kong (mínimo 2 réplicas)                                         |
| Observabilidad                | kube-prometheus-stack: Prometheus, Alertmanager y Grafana con los mismos dashboards y alertas    |
| Actualizaciones sin caída     | `maxSurge: 1`, `maxUnavailable: 0`, `preStop` y readiness                                        |
| Tolerancia a la caída de nodo | 2 réplicas repartidas de cada componente sin estado y reprogramación a los 30 s                  |

Comprobaciones y demos, cada una con un solo comando:

| Comando                                    | Qué demuestra                                                                      |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `make k8s-security-check`                  | Políticas de red con pods temporales, pods sin root, sin `:latest`, RBAC y Secrets |
| `make k8s-data-test` · `k8s-edge-test`     | TLS de datos y mensajería · Ingress, WAF, login PKCE y JWT                         |
| `make k8s-monitor-test` · `k8s-alert-test` | Targets en `up` y dashboards con datos · alerta disparada y registrada             |
| `make k8s-demo-hpa`                        | Carga con k6: las réplicas suben y vuelven al mínimo                               |
| `make k8s-demo-rollout`                    | Versión nueva y rollback con compras continuas, sin un solo error                  |
| `make k8s-demo-failover`                   | Se detiene un nodo y la tienda sigue vendiendo                                     |
| `make k8s-validate` · `k8s-scan`           | kustomize + kubeconform + kube-linter · Trivy (también en CI)                      |

Arquitectura con diagramas, requisitos, modo LAN (`PUBLIC_HOST`), resultados medidos y
limitaciones en [docs/kubernetes.md](docs/kubernetes.md).

## App móvil (Android e iOS)

`apps/mobile` (Expo + React Native) es un cliente más de la misma API: entra por el WAF, inicia
sesión en Keycloak (cliente público `techstore-mobile`, Authorization Code + PKCE, redirect
`techstore://auth/callback`) y envía `X-Client-Platform: android | ios`. Detalle completo en
[apps/mobile/README.md](apps/mobile/README.md).

**Android (celular físico por USB)**: instalar `infra/certs/ca.crt` en el celular como
certificado de usuario (solo debug, ver [docs/seguridad.md](docs/seguridad.md)) y luego:

```bash
pnpm --dir apps/mobile install
```

```bash
make mobile-android-reverse
```

```bash
cd apps/mobile && REACT_NATIVE_PACKAGER_HOSTNAME=localhost npx expo run:android --device
```

`make mobile-android-reverse` se repite cada vez que se reconecta el cable.

**iOS (simulador, requiere macOS con Xcode)**: el simulador comparte la red del Mac, así que no
hay `adb reverse`:

```bash
xcrun simctl keychain booted add-root-cert infra/certs/ca.crt
```

```bash
cd apps/mobile && npx expo run:ios
```
