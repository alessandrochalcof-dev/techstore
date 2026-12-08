# Arquitectura de TechStore

E-commerce distribuido y orientado a eventos. El navegador y la **app móvil** (React Native,
Android e iOS) entran **solo por el WAF**
(ModSecurity + OWASP CRS, `https://localhost`), que sirve el **Shell** y sus tres
microfrontends bajo el mismo origen y reenvía la API a **Kong**. La identidad la da **Keycloak**
(OIDC, tokens RS256). Cinco microservicios (tres en NestJS, dos en Go) tienen cada uno **su
propia base de datos** y se coordinan con eventos en **RabbitMQ** (la saga «Comprar»). La única
llamada síncrona entre servicios en el flujo de compra es la consulta de stock por **gRPC**.
**Todos los saltos van cifrados con TLS** (CA local de desarrollo). Seguridad por capas:
[seguridad.md](seguridad.md).

## 1. Vista general

```mermaid
flowchart LR
  subgraph Navegador
    shell["Shell (host)<br/>sesión OIDC en memoria"]
    mcat["mfe-catalog"]
    mcart["mfe-cart"]
    mord["mfe-orders"]
    shell -. "Module Federation (runtime)<br/>/mfe/*/remoteEntry.js" .-> mcat & mcart & mord
    mcat <-. "CustomEvent<br/>cart:*, order:created" .-> mcart
  end

  subgraph Movil["App móvil (Expo + React Native)"]
    app["Android · iOS<br/>tokens en SecureStore<br/>X-Client-Platform: android | ios"]
  end

  kc["Keycloak :8180 (HTTPS)<br/>realm techstore · RS256 · JWKS"]
  shell -- "OIDC Code + PKCE<br/>cliente techstore-web" --> kc
  app -- "OIDC Code + PKCE (navegador del sistema)<br/>cliente techstore-mobile · techstore://auth/callback" --> kc
  app -- "HTTPS /api (REST, SSE con Bearer)" --> waf

  waf["WAF :443 (80 → 301)<br/>nginx + ModSecurity + OWASP CRS<br/>HSTS · CSP · reglas propias"]
  Navegador -- "HTTPS (mismo origen)" --> waf

  subgraph SPAs["SPAs (nginx, HTTPS interno)"]
    sshell[shell]
    sremotes["mfe-catalog · mfe-cart · mfe-orders"]
  end
  waf -- "/ y /mfe/*" --> SPAs

  kong["Kong DB-less (HTTPS 8000 / grpcs 9080)<br/>jwt RS256 · rate-limiting · cors · correlation-id<br/>request-size-limiting · prometheus · opentelemetry"]
  waf -- "/api (REST, SSE) · gRPC" --> kong

  subgraph NestJS
    order[order]
    payment[payment]
    notif[notification]
  end
  subgraph Go
    catalog["catalog (REST)"]
    inv["inventory (gRPC + consumer)"]
  end

  kong -- "/api/auth/me → userinfo" --> kc
  kong -- "/api/products" --> catalog
  kong -- "/api/orders" --> order
  kong -- "/api/notifications (SSE)" --> notif
  kong -- "CheckStock (demo gRPC)" --> inv

  order -- "HTTPS: precios" --> catalog
  order -- "gRPC + TLS: CheckStock" --> inv
  catalog & order & notif & inv -. "JWKS (HTTPS)" .-> kc

  bus{{"RabbitMQ (amqps 5671)<br/>exchange topic techstore.events<br/>colas durables · retry · DLQ"}}
  order & inv & payment <--> bus
  bus --> notif

  subgraph PostgreSQL 16 ["PostgreSQL 16 (TLS obligatorio)"]
    kdb[(keycloak_db)]
    cdb[(catalog_db)]
    odb[(orders_db)]
    idb[(inventory_db)]
    pdb[(payments_db)]
  end
  kc --- kdb
  catalog --- cdb
  order --- odb
  inv --- idb
  payment --- pdb
  redis[(Redis)]
  catalog -- "caché de listados" --- redis
  notif -- "idempotencia de correos" --- redis

  subgraph Observabilidad["Observabilidad (127.0.0.1; detalle en 1.3)"]
    prom[Prometheus :9090] --> graf[Grafana :3300]
    prom --> am[Alertmanager :9093]
    jaeger[Jaeger :16686]
  end
  prom -. "/metrics (red interna, TLS)" .-> kong & catalog & order & inv & payment & notif & bus
  kong & order & inv & payment & catalog & notif -. "OTLP" .-> jaeger
```

| Pieza        | Tecnología                                                | Responsabilidad                                                                                             |
| ------------ | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| WAF          | nginx + ModSecurity v3 + OWASP CRS 4                      | Único punto público: TLS del navegador, filtrado de ataques, cabeceras, HTTP→HTTPS                          |
| Keycloak     | Keycloak 26 (OIDC)                                        | Login, registro, roles; emite tokens RS256 y publica la JWKS                                                |
| App móvil    | Expo + React Native, Expo Router, TanStack Query, Zustand | Android (físico por USB) e iOS (simulador): login PKCE, catálogo, carrito, checkout y pedidos en vivo (SSE) |
| Shell        | React 18, Webpack 5 MF, Zustand, oidc-client-ts           | Layout, rutas, login OIDC (PKCE), token en memoria y renovación silenciosa                                  |
| mfe-catalog  | React, TanStack Query                                     | Listado, búsqueda, filtros y detalle; emite `cart:item-added`                                               |
| mfe-cart     | React                                                     | Carrito en `localStorage`, checkout validado, `POST /api/orders`                                            |
| mfe-orders   | React, TanStack Query, fetch-event-source                 | Lista y detalle de pedidos con estado en vivo (SSE con Bearer en la cabecera)                               |
| Kong         | Kong 3 DB-less (`gateway/kong.yml`)                       | Gateway detrás del WAF: JWT RS256, límites, CORS, correlation-id, métricas                                  |
| catalog      | Go, chi, pgx, Redis                                       | CRUD de productos (escritura solo admin) con caché                                                          |
| inventory    | Go, gRPC, pgx                                             | Stock y reservas; `CheckStock` gRPC; consume `order.created` y pagos                                        |
| order        | NestJS, TypeORM, Outbox                                   | Crea pedidos y orquesta su estado según los eventos de la saga                                              |
| payment      | NestJS, TypeORM, Outbox                                   | Cobro simulado por tokens de prueba                                                                         |
| notification | NestJS, Redis                                             | Correo simulado (log) y SSE de cambios de estado por usuario                                                |

### 1.1 TLS en cada salto

```mermaid
flowchart LR
  B[Navegador] -- "HTTPS 443<br/>cert waf" --> W[WAF]
  B -- "HTTPS 8180<br/>cert keycloak" --> KC[Keycloak]
  W -- "HTTPS · proxy_ssl_verify" --> SPA[SPAs :8443]
  W -- "HTTPS / grpcs · proxy_ssl_verify" --> K[Kong]
  K -- "HTTPS / grpcs · tls_verify" --> S[Servicios]
  K -- "HTTPS (clave del realm, userinfo)" --> KC
  S -- "HTTPS (JWKS)" --> KC
  S -- "sslmode=verify-full" --> PG[(PostgreSQL)]
  KC -- "JDBC verify-full" --> PG
  S -- "amqps (CA + nombre)" --> MQ[(RabbitMQ)]
  O[Order] -- "gRPC + TLS (CA)" --> I[Inventory]
```

Todos los clientes validan **la CA local y el nombre del host**; Postgres rechaza conexiones TCP
sin TLS y RabbitMQ no tiene listener en claro. Solo el WAF (80/443) y Keycloak (8180) se publican
en el host.

### 1.2 Login OIDC (Authorization Code + PKCE)

```mermaid
sequenceDiagram
  autonumber
  actor U as Usuario
  participant S as Shell (navegador)
  participant KC as Keycloak
  participant W as WAF
  participant K as Kong
  participant SV as Servicio (Guard)

  U->>S: /login
  S->>S: genera code_verifier y code_challenge (S256)
  S->>KC: redirige a /auth?client_id=techstore-web&code_challenge=…
  U->>KC: usuario y contraseña (el Shell nunca los ve)
  KC-->>S: 302 a https://localhost/auth/callback?code=…
  S->>KC: POST /token (code + code_verifier)
  KC-->>S: access token RS256 (iss, aud=techstore-api, roles, 15 min)
  S->>S: guarda el token en memoria (store de sesión)
  S->>W: GET /api/orders · Authorization: Bearer …
  W->>W: reglas CRS (SQLi, XSS…)
  W->>K: HTTPS
  K->>K: plugin jwt: firma RS256 (clave del realm), iss, exp
  K->>SV: HTTPS
  SV->>SV: Guard: firma con la JWKS, iss, aud, exp, roles
  SV-->>U: 200
  Note over S,KC: antes de caducar: signinSilent en un iframe (sesión de Keycloak)<br/>ante un 401: una sola renovación y reintento
```

### 1.3 Observabilidad: Prometheus, Alertmanager y Grafana

Prometheus scrapea **cada componente por la red interna de Docker**, validando TLS con la CA local
(`ca_file`, nunca `insecure_skip_verify`). `/metrics` no tiene ruta pública: el WAF y Kong la
responden con 404. Prometheus, Alertmanager y Grafana solo escuchan en `127.0.0.1`.

```mermaid
flowchart LR
  subgraph Clientes
    web["Navegador<br/>X-Client-Platform: web"]
    mob["App móvil<br/>X-Client-Platform: android | ios"]
  end
  waf[WAF] --> kong[Kong]
  web & mob --> waf
  kong --> svc["order · payment · notification<br/>catalog · inventory"]

  subgraph Interna["Red interna de Docker (sin puertos publicados)"]
    svc
    kong
    kc[Keycloak :9000]
    rmq["RabbitMQ :15691<br/>(general + por cola)"]
    pge[postgres-exporter :9187] --- pg[(PostgreSQL)]
    rde[redis-exporter :9121] --- rd[(Redis)]
    wafe["waf-exporter :9113<br/>waf-log-exporter :9114"] --- waf
    cad[cAdvisor :8080<br/>contenedores]
  end

  prom["Prometheus<br/>127.0.0.1:9090<br/>reglas de grabación + 11 alertas"]
  prom -. "HTTPS /metrics<br/>client_platform por petición" .-> svc
  prom -. "HTTPS Status API :8100" .-> kong
  prom -. "HTTP (gestión, solo red interna)" .-> kc
  prom -. HTTPS .-> rmq & pge & rde & wafe
  prom -. HTTP .-> cad
  prom -- "alertas (HTTPS)" --> am["Alertmanager<br/>127.0.0.1:9093<br/>agrupa · inhibe · silencia"]
  am -- "webhook (HTTPS)" --> al["alert-logger<br/>(correo simulado: log JSON)"]
  prom --> graf["Grafana 127.0.0.1:3300<br/>4 dashboards provisionados"]
```

Las peticiones HTTP se etiquetan con `client_platform` (`web`, `android`, `ios` o `unknown`) a partir
de `X-Client-Platform`; así el dashboard RED separa el tráfico de la web y de cada app móvil.
Métricas, alertas y consultas: [observabilidad.md](observabilidad.md).

## 2. Secuencia de «Comprar» (saga coreografiada)

```mermaid
sequenceDiagram
  autonumber
  actor U as Cliente (mfe-cart)
  participant W as WAF
  participant K as Kong
  participant O as Order
  participant C as Catalog
  participant I as Inventory
  participant MQ as RabbitMQ
  participant P as Payment
  participant N as Notification

  U->>W: POST /api/orders (JWT de Keycloak, HTTPS)
  W->>W: reglas OWASP CRS
  W->>K: HTTPS
  K->>K: valida JWT, rate limit, X-Correlation-ID, traceparent
  K->>O: POST /api/orders
  O->>O: valida DTO
  O->>C: GET /products/:id (precios reales)
  O->>I: gRPC CheckStock
  I-->>O: disponible
  O->>O: TX: pedido PENDING + order.created en outbox
  O-->>U: 201 {status: PENDING}
  U->>N: SSE /api/notifications/stream (vía Kong)
  O->>MQ: relay del outbox publica order.created
  MQ->>N: order.created → «pedido recibido»
  MQ->>I: order.created
  alt hay stock
    I->>I: TX: reservar + processed_events
    I->>MQ: stock.reserved
    MQ->>P: stock.reserved
    alt pago aprobado (tok_visa)
      P->>MQ: payment.approved (outbox)
      MQ->>I: payment.approved → reserva COMMITTED
      MQ->>O: payment.approved
      O->>MQ: order.confirmed (outbox)
      MQ->>N: order.confirmed
      N-->>U: SSE order-status CONFIRMED
    else pago rechazado
      P->>MQ: payment.failed (outbox)
      MQ->>I: payment.failed → libera stock (compensación)
      MQ->>O: payment.failed
      O->>MQ: order.cancelled (outbox)
      MQ->>N: order.cancelled
      N-->>U: SSE order-status CANCELLED (motivo)
    end
  else sin stock
    I->>MQ: stock.failed (motivo)
    MQ->>O: stock.failed
    O->>MQ: order.cancelled (outbox)
    MQ->>N: order.cancelled
    N-->>U: SSE order-status CANCELLED (motivo)
  end
```

- Es una saga **coreografiada**: nadie da órdenes; cada servicio reacciona a eventos y publica
  los suyos. Order es dueño del estado del pedido y la máquina de estados no retrocede
  (`PENDING → CONFIRMED | CANCELLED`).
- La consulta gRPC del paso 6 es orientativa (rechazo temprano y 503 si Inventory no responde);
  la reserva del paso 13 es la que decide, dentro de una transacción con bloqueo de filas.
- Toda la secuencia comparte **un único trace** en Jaeger y el mismo `correlationId` en los logs.

## 3. Eventos

```mermaid
flowchart LR
  O[order] -- order.created --> X((techstore.events))
  X -- order.created --> qi[inventory.order-created] --> I[inventory]
  X -- order.created --> qp1[payment.order-created] --> P[payment]
  I -- "stock.reserved / stock.failed" --> X
  X -- stock.reserved --> qp2[payment.stock-reserved] --> P
  X -- stock.failed --> qo1[order.stock-failed] --> O
  P -- "payment.approved / payment.failed" --> X
  X -- payment.approved --> qo2[order.payment-approved] --> O
  X -- payment.failed --> qo3[order.payment-failed] --> O
  X -- payment.approved --> qi2[inventory.payment-approved] --> I
  X -- payment.failed --> qi3[inventory.payment-failed] --> I
  O -- "order.confirmed / order.cancelled" --> X
  X -- "order.created / confirmed / cancelled" --> qn[notification.email] --> N[notification]
  X -- "order.* (cola efímera por réplica)" --> qs[SSE] --> N
```

| Routing key        | Productor | Consumidores               | Payload v1                                       |
| ------------------ | --------- | -------------------------- | ------------------------------------------------ |
| `order.created`    | order     | inventory, payment, notif. | `orderId, userId, items[], total, paymentToken?` |
| `stock.reserved`   | inventory | payment                    | `orderId, userId, total`                         |
| `stock.failed`     | inventory | order                      | `orderId, userId, reason`                        |
| `payment.approved` | payment   | order, inventory           | `orderId, userId, paymentId, amount`             |
| `payment.failed`   | payment   | order, inventory           | `orderId, userId, reason`                        |
| `order.confirmed`  | order     | notification               | `orderId, userId`                                |
| `order.cancelled`  | order     | notification               | `orderId, userId, reason`                        |

**Garantías de entrega**

```mermaid
flowchart LR
  q[cola] -- "error transitorio" --> r1[q.retry.1 · TTL 1 s] --> q
  q -- "2º fallo" --> r2[q.retry.2 · TTL 5 s] --> q
  q -- "3er fallo" --> r3[q.retry.3 · TTL 25 s] --> q
  q -- "4º fallo o error permanente<br/>(no cumple el contrato)" --> dlq[q.dlq]
```

- Sobre común `eventId, type, version, occurredAt, correlationId, payload`; esquemas Zod
  versionados en `packages/contracts` (y exportados a JSON Schema para Go). Las pruebas de
  contrato verifican que cada consumer acepta los ejemplos publicados y rechaza los inválidos.
- **Outbox** en order y payment: el evento se guarda en la misma transacción que el cambio de
  estado y un relay lo publica con confirmaciones del broker (`FOR UPDATE SKIP LOCKED`).
- **Consumers idempotentes**: tabla `processed_events` por servicio (el `eventId` se registra en
  la misma transacción que el efecto); inventory guarda además el evento resultante para
  republicarlo si llega un duplicado.
- Cabeceras de cada mensaje: `x-correlation-id`, `traceparent` y, en reintentos,
  `x-retry-count`, `x-last-error`, `x-original-routing-key`.

## 4. Datos: una base por servicio

```mermaid
erDiagram
  PRODUCTS {
    uuid id PK
    varchar sku UK
    varchar name
    varchar category
    varchar brand
    int price_cents
  }
  STOCK {
    uuid product_id PK "id de catalog (sin FK entre BD)"
    int available
    int reserved
  }
  RESERVATIONS {
    uuid order_id PK
    uuid product_id PK, FK
    int quantity
    varchar status "RESERVED | RELEASED | COMMITTED"
  }
  ORDERS {
    uuid id PK
    uuid user_id "sub de Keycloak"
    varchar status "PENDING | CONFIRMED | CANCELLED"
    int total_cents
    varchar cancel_reason
    jsonb shipping_address
  }
  ORDER_ITEMS {
    uuid id PK
    uuid order_id FK
    uuid product_id
    varchar product_name "copia en el momento de la compra"
    int quantity
    int unit_price_cents
  }
  PAYMENTS {
    uuid id PK
    uuid order_id UK
    uuid user_id
    int amount_cents
    varchar payment_token
    varchar status
    varchar failure_reason
  }
  OUTBOX {
    uuid id PK
    varchar routing_key
    jsonb payload
    jsonb trace_context
    timestamptz published_at
    int attempts
  }
  PROCESSED_EVENTS {
    uuid event_id PK
    varchar routing_key
  }
  STOCK ||--o{ RESERVATIONS : "reserva"
  ORDERS ||--|{ ORDER_ITEMS : "contiene"
```

| Base           | Servicio  | Tablas                                                 |
| -------------- | --------- | ------------------------------------------------------ |
| `keycloak_db`  | Keycloak  | esquema propio de Keycloak (usuarios, realm, sesiones) |
| `catalog_db`   | catalog   | `products` (+ caché en Redis)                          |
| `inventory_db` | inventory | `stock`, `reservations`, `processed_events`            |
| `orders_db`    | order     | `orders`, `order_items`, `outbox`, `processed_events`  |
| `payments_db`  | payment   | `payments`, `outbox`, `processed_events`               |

- No hay claves foráneas ni consultas entre bases: los servicios solo comparten **identificadores**
  (`productId`, `userId`, `orderId`). Order copia nombre y precio de cada producto en
  `order_items`, para que el pedido no cambie si el catálogo cambia.
- Cada servicio aplica sus migraciones al arrancar (TypeORM en NestJS, golang-migrate en Go).
- Notification no tiene base: su estado (conexiones SSE) vive en memoria.

## 5. Transversal

- **Seguridad**: WAF (ModSecurity + CRS) como único punto público; TLS en todos los saltos;
  identidad en Keycloak (OIDC + PKCE, RS256). Kong valida firma, `exp` e `iss` del JWT y cada
  servicio vuelve a validar con la JWKS y aplica roles con Guards (defensa en profundidad).
  Secretos solo por variables de entorno. Detalle: [seguridad.md](seguridad.md).
- **Observabilidad**: logs JSON con `correlationId` y `trace_id`; `/metrics` en cada servicio;
  trazas OpenTelemetry → Jaeger; dashboard de Grafana provisionado. Detalle en el README.
- **Salud**: cada servicio expone `/health` (BD y broker) usado por los healthchecks de Compose;
  `make up` espera a que todo esté sano.
- **Escalado**: los servicios son sin estado (salvo las conexiones SSE) y se pueden replicar con
  `docker compose up --scale <servicio>=N` (ver README). En Kubernetes lo hace un HPA (sección 6).

## 6. Despliegue en Kubernetes

La arquitectura lógica no cambia: Kubernetes sustituye a Compose como plataforma. Las mismas
imágenes, `gateway/kong.yml`, la plantilla del WAF y el realm de Keycloak se despliegan en un
clúster k3d de 3 nodos con Kustomize (`deploy/k8s`). Detalle, diagramas por capa y resultados
medidos en [kubernetes.md](kubernetes.md).

```mermaid
flowchart LR
  user["Navegador · app móvil"] --> lb["Balanceador de k3d<br/>80 · 443 · 8180"]
  lb --> ing["Traefik (Ingress)<br/>TLS público · 80 → HTTPS"]

  subgraph edge["ns techstore-edge"]
    waf["WAF ×2"]
  end
  subgraph apps["ns techstore-apps"]
    kong["Kong ×2–3 · HPA"]
    front["shell + 3 microfrontends ×2"]
    svcs["catalog · order (HPA ×2–4)<br/>inventory · payment · notification ×2"]
  end
  subgraph identity["ns techstore-identity"]
    kc["Keycloak"]
  end
  subgraph data["ns techstore-data (nodo server)"]
    pg[("PostgreSQL")]
    mq{{"RabbitMQ"}}
    rd[("Redis")]
  end
  subgraph mon["ns monitoring"]
    obs["Prometheus · Alertmanager · Grafana"]
  end

  ing --> waf
  ing -- ":8180" --> kc
  waf --> front
  waf --> kong --> svcs
  svcs --> pg & mq & rd
  svcs -. JWKS .-> kc
  kc --> pg
  obs -. "/metrics (HTTPS con la CA)" .-> edge & apps & identity & data
```

| Aspecto             | Docker Compose                                   | Kubernetes (k3d)                                                      |
| ------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| Punto de entrada    | WAF publicado en 80/443                          | Ingress (Traefik) → WAF; el WAF sigue filtrando todo el tráfico       |
| Certificados        | `infra/certs/generate.sh` (openssl)              | cert-manager con la misma CA; rotación automática                     |
| Secretos            | `.env`                                           | Secrets generados al desplegar, nunca en el repositorio               |
| Red interna         | Una red de Docker; puertos internos sin publicar | NetworkPolicies: todo denegado salvo la matriz de flujos              |
| Réplicas y escalado | `--scale` manual                                 | Deployments con 2 réplicas repartidas y HPA por CPU                   |
| Actualizaciones     | Recrear el contenedor                            | Rolling update sin caída y rollback                                   |
| Fallos              | `restart: unless-stopped`                        | Sondas, reprogramación en otro nodo a los 30 s, PodDisruptionBudgets  |
| Observabilidad      | Prometheus, Alertmanager, Grafana y Jaeger       | kube-prometheus-stack con las mismas reglas y dashboards (sin Jaeger) |
| Migraciones y seed  | Al arrancar cada servicio / `make seed`          | Jobs en cada despliegue                                               |

Lo que Kubernetes **no** resuelve aquí: PostgreSQL, RabbitMQ y Redis tienen una réplica con disco
local y hay un solo nodo de plano de control. Qué sobrevive a la caída de un nodo y qué no, en
[kubernetes.md](kubernetes.md#qué-sobrevive-a-la-caída-de-un-nodo-y-qué-no).
