# Kubernetes (k3d)

Docker Compose sigue siendo el entorno de desarrollo; Kubernetes es el destino de despliegue.
Este documento cubre el clúster local, la estructura de manifiestos y las imágenes. Los
capa de datos y mensajería, la identidad, el gateway, el WAF y la entrada. Los servicios de
negocio, los frontends y la observabilidad se añaden en los pasos siguientes.

## Requisitos

| Herramienta    | Versión probada | Notas                                                                      |
| -------------- | --------------- | -------------------------------------------------------------------------- |
| Docker Desktop | 29.8 (WSL2)     | ~11,5 GiB asignados: alcanza para `dev` (≈ 6–7 GiB) y `lite` (≈ 3,5 GiB)   |
| k3d            | 5.9.0           | `winget install k3d.k3d`                                                   |
| kubectl        | 1.36            | Kustomize integrado (`kubectl kustomize`, `kubectl apply -k`)              |
| Helm           | 4.3             | `winget install Helm.Helm`; solo para cert-manager y kube-prometheus-stack |
| make y bash    | GNU Make 4.4    | `winget install ezwinports.make`; bash de MSYS2 o Git Bash                 |

Los targets llaman a scripts de bash: ejecútalos desde MSYS2 UCRT64 o Git Bash. En PowerShell,
`bash` puede resolver al de WSL, que no ve el Docker ni el `kubectl` de Windows.

Compose y el clúster publican los mismos puertos (80, 443 y 8180), así que no pueden estar
arriba a la vez: `make down` antes de `make k8s-up`. Si el puerto está ocupado, `k8s-up` se
detiene y dice qué contenedor lo usa.

## Comandos

| Comando                                    | Qué hace                                                                                                                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make k8s-up`                              | Crea el clúster (1 server + 2 agents), espera 3 nodos Ready y metrics-server y aplica los namespaces. Idempotente: si el clúster existe, lo arranca.                                                                                                    |
| `make k8s-build`                           | Construye las 9 imágenes con tag versionado y las importa en los 3 nodos.                                                                                                                                                                               |
| `make k8s-deploy`                          | Instala cert-manager, ajusta Traefik, genera los Secrets que falten y aplica el overlay con el tag del último build y las URLs de `PUBLIC_HOST`. Espera, en orden, a datos, migraciones, Keycloak, servicios, seed, frontends, Kong y WAF. Idempotente. |
| `make k8s-test`                            | Pruebas de humo (pods, entrada, saga, réplicas de Order e Inventory, app móvil) y E2E de Playwright contra el clúster. `K8S_E2E_RUNS=3` repite Playwright tres veces.                                                                                   |
| `make k8s-data-test`                       | Comprueba la capa de datos: TLS verificado, rechazos, bases, migraciones, topología y Redis.                                                                                                                                                            |
| `make k8s-edge-test`                       | Comprueba la entrada desde este equipo: redirección a HTTPS, cabeceras, login PKCE, `iss`, 401 y 403.                                                                                                                                                   |
| `make k8s-monitor-test`                    | Observabilidad: targets en `up`, scrapes HTTPS con la CA, reglas, dashboards con datos tras una compra y `/metrics` cerrado desde fuera.                                                                                                                |
| `make k8s-alert-test`                      | Escala Payment a 0 y espera `ServiceDown` en Prometheus y en alert-logger (unos 2 minutos).                                                                                                                                                             |
| `make k8s-grafana` / `make k8s-prometheus` | Abre Grafana (`localhost:3300`) o Prometheus (`localhost:9090`) con un port-forward.                                                                                                                                                                    |
| `make k8s-status`                          | Nodos, `kubectl top nodes`, pods por estado, eventos Warning e imágenes por nodo.                                                                                                                                                                       |
| `make k8s-netpol-test`                     | Comprueba que el CNI aplica NetworkPolicies.                                                                                                                                                                                                            |
| `make k8s-down`                            | Elimina el clúster y sus volúmenes.                                                                                                                                                                                                                     |

Variables (en `.env` o en la línea de comandos):

| Variable                                           | Por defecto                | Uso                                                 |
| -------------------------------------------------- | -------------------------- | --------------------------------------------------- |
| `PUBLIC_HOST`                                      | `localhost`                | Nombre o IP con que se llega al clúster (ver abajo) |
| `K8S_OVERLAY`                                      | `dev`                      | Overlay de Kustomize: `dev` o `lite`                |
| `WAF_HTTP_PORT`, `WAF_HTTPS_PORT`, `KEYCLOAK_PORT` | `80`, `443`, `8180`        | Puertos públicos, los mismos que en Compose         |
| `IMAGE_TAG`                                        | `<versión>-<commit>`       | Fuerza el tag de `k8s-build`                        |
| `K3S_IMAGE`                                        | `rancher/k3s:v1.35.5-k3s1` | Versión de Kubernetes del clúster                   |
| `K8S_API_PORT`                                     | `6550`                     | Puerto local de la API de Kubernetes                |

`make k8s-up` deja `k3d-techstore` como contexto actual de `kubectl`. Los scripts siempre usan
ese contexto de forma explícita, así que no tocan otros clústeres.

## Clúster y puertos

```
navegador / celular
        │  PUBLIC_HOST:80, :443, :8180
        ▼
k3d-techstore-serverlb   (balanceador de k3d, único contenedor con puertos publicados)
        ▼
3 nodos: server-0, agent-0, agent-1   (ServiceLB de k3s)
        ▼
Traefik (Ingress de k3s) → WAF → Kong → servicios        Keycloak en :8180
```

El balanceador reenvía 80 y 443 a Traefik, que entrega el tráfico al WAF; todo el tráfico de la
aplicación pasa por el WAF. El 8180 es de Keycloak, igual que en Compose, para que el `iss` de
los tokens no cambie entre entornos. Ver [Entrada](#entrada-ingress-waf-y-kong).

### PUBLIC_HOST y modo LAN

| `PUBLIC_HOST`             | Los puertos escuchan en | Quién llega                                         |
| ------------------------- | ----------------------- | --------------------------------------------------- |
| `localhost` (por defecto) | `127.0.0.1`             | Este equipo, y el celular por USB con `adb reverse` |
| IP de la laptop en la red | `0.0.0.0`               | Cualquier equipo de la red local (celular por WiFi) |

`PUBLIC_HOST` decide dos cosas: en qué interfaz se publican los puertos (al crear el clúster) y
qué URLs quedan dentro de los bundles de los frontends (al construir las imágenes). Para cambiar
de modo:

```bash
make k8s-down
PUBLIC_HOST=192.168.1.50 make k8s-up
PUBLIC_HOST=192.168.1.50 make k8s-build
```

Lo más cómodo es fijarlo en `.env`. En modo LAN, Windows puede pedir permiso de firewall para
Docker Desktop, y la IP no debe cambiar (reserva DHCP o IP fija). `k8s-up` avisa si la IP no
aparece en `ipconfig`.

## Estructura de manifiestos

```
deploy/k8s/
  base/                 namespaces
  base/data/            PostgreSQL, RabbitMQ, Redis, certificados y Jobs de migración
  base/identity/        Keycloak, su certificado y su Ingress
  base/apps/            Kong, Job kong-config, servicios, frontends, seed, ConfigMaps y certificados
  base/edge/            WAF, Ingress, certificado público y transporte TLS de Traefik
  components/observability/  exporters, alert-logger, ServiceMonitors, alertas y dashboards
  platform/             cert-manager, ajustes de Traefik y valores de kube-prometheus-stack
  secrets/              plantillas de los Secrets (sin valores)
  overlays/dev/         réplicas y observabilidad completas
  overlays/lite/        réplicas en 1, sin kube-prometheus-stack, Jaeger ni cAdvisor
  scripts/              cluster.sh, build.sh, deploy.sh, test.sh, *-check.sh y lib.sh
  tests/                manifiestos de las pruebas (netpol, data)
  VERSION               versión del despliegue (primera parte del tag de las imágenes)
```

| Namespace            | Contenido                    |
| -------------------- | ---------------------------- |
| `techstore-edge`     | WAF                          |
| `techstore-apps`     | Kong, servicios y frontends  |
| `techstore-data`     | PostgreSQL, RabbitMQ y Redis |
| `techstore-identity` | Keycloak                     |
| `monitoring`         | Observabilidad               |

Los ConfigMaps de configuración se generan de los mismos ficheros que usa Compose
(`gateway/kong.yml`, `gateway/docker-entrypoint.sh`, `infra/waf/*`,
`infra/keycloak/realm-techstore.json`, `infra/postgres/*`). Como están fuera de `deploy/k8s`,
Kustomize necesita un permiso explícito. Para ver lo que aplica un overlay sin tocar el clúster:

```bash
kubectl kustomize --load-restrictor LoadRestrictionsNone deploy/k8s/overlays/lite
```

El overlay `dev` pone 2 réplicas de WAF, Kong, Catalog, Order y Shell, repartidas entre nodos;
`lite` deja 1 de cada uno.

## Imágenes

`make k8s-build` construye, con los mismos Dockerfiles que Compose, `techstore/<nombre>:<tag>`
para `catalog`, `inventory`, `order`, `payment`, `notification`, `shell`, `mfe-catalog`,
`mfe-cart` y `mfe-orders`. WAF, Kong, Keycloak y las bases usan imágenes públicas.

- **Tag**: `<deploy/k8s/VERSION>-<commit corto>`, por ejemplo `1.0.0-8e6fcf8`. Si hay cambios sin
  commitear en el código que entra en las imágenes, termina en `-dirty`. `latest` se rechaza.
- **Distribución**: `k3d image import` copia las imágenes al containerd de los 3 nodos, sin
  registro. Así un pod puede reprogramarse en cualquier nodo sin descargar nada. El script
  comprueba que cada nodo tenga las 9 imágenes con ese tag.
- **Registro del build**: el tag y las URLs usadas quedan en `deploy/k8s/.build/images.env`
  (ignorado por git); `make k8s-deploy` lo lee y fija el tag con el transformador `images` de
  Kustomize. En el repo los manifiestos llevan el tag `0.0.0-unset`, que no existe.
- Los frontends llevan `PUBLIC_HOST` dentro del bundle: si lo cambias, repite `make k8s-build`.

El primer build tarda unos 6 minutos en este equipo; los siguientes aprovechan la caché de Docker.

## metrics-server

k3s lo instala por defecto en `kube-system`. `make k8s-up` no termina hasta que
`kubectl top nodes` responde, porque el HPA depende de él.

## NetworkPolicies

k3s usa Flannel como CNI, que por sí solo no aplica NetworkPolicies; las aplica el controlador
de políticas integrado en k3s (kube-router), activo por defecto. Como un CNI que no las soporta
las acepta sin error y deja pasar todo, se comprueba con tráfico real:

```bash
make k8s-netpol-test
```

La prueba crea el namespace `netpol-test` con un servidor nginx y dos clientes, y lo borra al
terminar. Resultado en este clúster, con los tres pods en nodos distintos:

| Paso                                                 | `client-allowed` → server | `client-denied` → server |
| ---------------------------------------------------- | ------------------------- | ------------------------ |
| Sin políticas                                        | pasa                      | pasa                     |
| `default-deny.yaml` (denegar toda la entrada)        | bloqueado                 | bloqueado                |
| `allow-client.yaml` (puerto 80 desde `role=allowed`) | pasa                      | bloqueado                |

Las reglas tardan unos segundos en programarse en cada nodo, así que la prueba reintenta hasta
60 s antes de fallar.

## Certificados (cert-manager)

`make k8s-deploy` instala cert-manager con Helm (versión fijada, valores en
`deploy/k8s/platform/cert-manager-values.yaml`) y crea el ClusterIssuer `techstore-ca`, que firma
con la CA de desarrollo de `infra/certs`, la misma de Compose. Si la CA no existe, la genera con
`infra/certs/generate.sh`. La llave de la CA se carga como Secret en el namespace `cert-manager`;
su certificado público queda como ConfigMap `techstore-ca` en cada namespace de TechStore para
que los clientes validen a los servidores.

Cada componente declara un `Certificate` y recibe un Secret con `tls.crt`, `tls.key` y `ca.crt`:

| Namespace            | Certificados                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `techstore-edge`     | `edge-tls` (el público, lo presenta Traefik) y `waf-tls`                                                                |
| `techstore-identity` | `keycloak-tls`                                                                                                          |
| `techstore-apps`     | `kong-tls` y uno por servicio y frontend (`catalog`, `inventory`, `order`, `payment`, `notification`, `shell`, `mfe-*`) |
| `techstore-data`     | `postgres-tls` y `rabbitmq-tls`                                                                                         |

- **SAN**: nombre corto del Service, sus nombres completos, `localhost` y `127.0.0.1`. Cuando
  `PUBLIC_HOST` no es `localhost`, `make k8s-deploy` lo añade a todos (como IP o como nombre DNS).
- **Renovación**: duran un año y cert-manager los renueva solo 30 días antes de caducar,
  actualizando el Secret. Keycloak recarga su certificado sin reiniciar; los demás lo leen al
  arrancar: `kubectl -n <namespace> rollout restart deployment/<nombre>` (o `statefulset/…`).
- La llave de la CA solo existe en `infra/certs` (ignorado por git) y en el Secret del clúster.

## Secrets

| Secret                       | Contenido                                                             |
| ---------------------------- | --------------------------------------------------------------------- |
| `postgres-credentials`       | Usuario y contraseña de PostgreSQL                                    |
| `rabbitmq-credentials`       | Usuario y contraseña de RabbitMQ (para los clientes)                  |
| `rabbitmq-definitions-users` | Usuario con el hash de la contraseña (lo importa el broker)           |
| `redis-credentials`          | Contraseña de Redis                                                   |
| `keycloak-credentials`       | Administrador de la consola de Keycloak                               |
| `keycloak-realm-secrets`     | Usuarios de prueba, secreto del cliente de pruebas y login con Google |

- Las contraseñas se generan con `openssl rand` la primera vez; en los despliegues siguientes
  se conservan, porque los datos del volumen ya dependen de ellas.
- En el repo solo hay plantillas (`deploy/k8s/secrets/*.yaml.tpl`). El script sustituye los
  marcadores en memoria y envía el resultado a `kubectl apply` por la entrada estándar: los
  valores no se escriben en disco, no van en argumentos de comandos y no aparecen en los logs.
- Los cuatro primeros están en `techstore-data` y sus valores son siempre aleatorios,
  independientes de `.env`. `postgres-credentials` se copia a `techstore-identity` para Keycloak,
  y los de PostgreSQL, RabbitMQ y Redis a `techstore-apps` para los servicios.
- Los de Keycloak (`techstore-identity`) toman de `.env` lo que esté definido (`ADMIN_*`,
  `CUSTOMER_*`, `KEYCLOAK_ADMIN*`, `KEYCLOAK_TESTS_CLIENT_SECRET`, `GOOGLE_*`) y generan el resto:
  son las identidades de demostración que usan las pruebas y la app móvil.
- Para leer un valor:
  `kubectl -n techstore-identity get secret keycloak-credentials -o jsonpath='{.data.KEYCLOAK_ADMIN_PASSWORD}' | base64 -d`.
- Para rotarlas hay que recrear el volumen del componente (o el clúster con `make k8s-down`):
  PostgreSQL y RabbitMQ solo aplican el usuario inicial sobre un volumen vacío.

## Entrada: Ingress, WAF y Kong

```
navegador ──TLS (edge-tls)──▶ Traefik ──TLS (waf-tls)──▶ WAF ──TLS (kong-tls)──▶ Kong ──TLS──▶ servicios
                               │  :8180
                               └────────TLS (keycloak-tls)──▶ Keycloak ──TLS──▶ PostgreSQL
```

TLS en cada salto, y cada cliente valida el certificado del siguiente con la CA y el nombre
del servicio. No hay ningún `insecureSkipVerify`.

| Componente | Namespace            | Qué hace                                                                                   |
| ---------- | -------------------- | ------------------------------------------------------------------------------------------ |
| Traefik    | `kube-system`        | Ingress de k3s. Termina el TLS del navegador y reencripta hacia el WAF y hacia Keycloak.   |
| WAF        | `techstore-edge`     | ModSecurity + OWASP CRS en modo bloqueo. Añade las cabeceras de seguridad. Reenvía a Kong. |
| Kong       | `techstore-apps`     | DB-less: JWT RS256, rate limiting, CORS, correlation-id, límite de tamaño y métricas.      |
| Keycloak   | `techstore-identity` | Realm `techstore` importado del mismo JSON que Compose.                                    |

- **Traefik** se ajusta con un `HelmChartConfig` (`platform/traefik-config.yaml.tpl`): entrypoint
  `keycloak` en el puerto público de Keycloak, redirección permanente de HTTP a HTTPS y recursos.
  Hacia los backends usa un `ServersTransport` por servicio con `rootCAs` (ConfigMap
  `techstore-ca`) y `serverName`. El certificado público es el de por defecto (`TLSStore`), porque
  se llega por `localhost` o por IP y una IP no envía SNI.
- **WAF**: misma plantilla de nginx y mismas reglas que Compose. Los nombres de los upstreams
  llegan por variables (`KONG_HOST`, `SHELL_HOST`, `MFE_*_HOST`) porque el `resolver` de nginx
  necesita el nombre completo del Service; el certificado se sigue validando contra el nombre corto.
- **Keycloak**: `KC_HOSTNAME` es `https://<PUBLIC_HOST>:<puerto>`, así que el `iss` de los tokens
  es el mismo para el navegador y para los servicios. Una réplica con caché local. El realm se
  importa solo al crear `keycloak_db`: si cambias `PUBLIC_HOST` después, las URLs de redirección
  del realm quedan con el valor anterior y hay que recrear el clúster (`make k8s-down`).
- **Kong**: el Job `kong-config` ejecuta el mismo script que el entrypoint de Compose
  (`gateway/docker-entrypoint.sh`, con `KONG_RENDER_ONLY`): descarga la clave pública RS256 del
  realm por HTTPS, completa `gateway/kong.yml` y publica el resultado como ConfigMap
  `kong-declarative`; si cambió, reinicia Kong. Corre en cada `make k8s-deploy`; si Keycloak rota
  su clave, basta con volver a desplegar. Su ServiceAccount solo puede tocar ese ConfigMap y ese
  Deployment. La Admin API de Kong solo escucha en loopback.

Limitaciones conocidas:

- **Rate limiting por IP**: tras el balanceador de k3d y Traefik, Kong ve la IP del proxy, no la
  del cliente, así que el límite por IP actúa como un límite global. Además es `policy: local`:
  con 2 réplicas de Kong (overlay `dev`) cada una lleva su cuenta.
- Hasta desplegar los servicios, una ruta protegida con token válido responde 500 (Kong no
  encuentra el servicio) y Kong registra errores al enviar trazas a Jaeger, que aún no existe.
- La consola de administración de Keycloak queda accesible en su puerto, como en Compose.

### Comprobación de la entrada

```bash
make k8s-edge-test
```

Primero revisa la configuración (transportes TLS de Traefik, WAF en bloqueo, certificados
emitidos) y luego ejecuta `tests/e2e/k8s-edge.e2e.mjs` desde este equipo, validando el
certificado público con la CA:

| Comprobación                                                        | Resultado esperado                            |
| ------------------------------------------------------------------- | --------------------------------------------- |
| `http://<PUBLIC_HOST>/…`                                            | 301 a `https://…`                             |
| Certificado público                                                 | firmado por la CA, SAN con `PUBLIC_HOST`      |
| Cabeceras (HSTS, CSP, `X-Content-Type-Options`, `X-Frame-Options`…) | presentes                                     |
| SQLi y XSS en la URL y en el cuerpo                                 | 403 del WAF                                   |
| Método no permitido / rutas `/metrics`                              | 405 / 404                                     |
| Login en el formulario de Keycloak (Authorization Code + PKCE)      | tokens RS256                                  |
| `iss` del access token, del id token y del descubrimiento OIDC      | `https://<PUBLIC_HOST>:8180/realms/techstore` |
| Contraseña incorrecta                                               | no inicia sesión                              |
| `/api/orders`, `/api/auth/me` y el stream SSE sin token             | 401 con `X-Correlation-ID`                    |
| Token manipulado o con firma inválida                               | 401                                           |
| `/api/auth/me` con token (Kong → Keycloak por HTTPS)                | 200, límite 20/min                            |
| Preflight CORS desde el origen público / desde otro origen          | permitido / no permitido                      |

El login de la prueba no usa navegador: envía el formulario de Keycloak con `fetch`, así no
depende de tener Chromium instalado.

## Datos y mensajería

Todo vive en `techstore-data`. Cada componente es un StatefulSet de una réplica con su volumen
(`local-path`), requests y limits, sin root, sin capacidades y sin token de ServiceAccount.

| Componente | Imagen                            | Volumen | Requests → limits        | Puertos                              |
| ---------- | --------------------------------- | ------- | ------------------------ | ------------------------------------ |
| PostgreSQL | `postgres:16-alpine`              | 2Gi     | 100m/256Mi → 1 CPU/512Mi | 5432 (solo TLS)                      |
| RabbitMQ   | `rabbitmq:3.13-management-alpine` | 1Gi     | 100m/256Mi → 1 CPU/512Mi | 5671 (amqps), 15691 (métricas HTTPS) |
| Redis      | `redis:7-alpine`                  | 1Gi     | 50m/64Mi → 500m/256Mi    | 6379                                 |

Nombres de servicio: `postgres`, `rabbitmq` y `redis` dentro del namespace;
`<nombre>.techstore-data.svc.cluster.local` desde los demás. Ambas formas están en los
certificados.

- **PostgreSQL**: crea `keycloak_db`, `catalog_db`, `orders_db`, `inventory_db` y `payments_db`
  al inicializar el volumen. TLS obligatorio (`pg_hba`: `hostnossl … reject`) y contraseñas
  `scram-sha-256`. Las probes usan `pg_isready` por TCP, así que el pod no queda Ready hasta que
  las bases existen y TLS está activo.
- **RabbitMQ**: solo `amqps` (5671), sin listener en claro. El usuario, el vhost y la topología
  se importan al arrancar desde `/etc/rabbitmq/definitions`: el usuario viene del Secret y la
  topología de `base/data/rabbitmq/10-topology.json` (exchange `techstore.events`, 9 colas de
  trabajo, 9 DLQ y 27 colas de reintento, con los mismos argumentos que declaran los servicios).
  No existe el usuario `guest`. Las métricas de Prometheus solo salen por HTTPS (15691). La UI
  de gestión escucha en loopback: `kubectl -n techstore-data port-forward rabbitmq-0 15672`.
- **Redis**: con contraseña y persistencia AOF, porque además de caché guarda qué correos ya se
  enviaron. Sin TLS, igual que en Compose.

Si cambias los tiempos de reintento de un servicio (`RETRY_DELAYS*`), cambia también el TTL de
sus colas en `10-topology.json`: RabbitMQ rechaza declarar una cola existente con otros argumentos.

### Migraciones

Cuatro Jobs (`migrate-catalog`, `migrate-inventory`, `migrate-order`, `migrate-payment`) usan la
imagen de cada servicio con un comando nuevo: `migrate` en los de Go y `node dist/migrate.js` en
los de NestJS. Solo necesitan las variables de la base de datos y se conectan con
`sslmode=verify-full`. Son idempotentes: golang-migrate y TypeORM registran lo ya aplicado.
`make k8s-deploy` borra los Jobs anteriores y los vuelve a crear, porque un Job no se puede
modificar. `keycloak_db` la migra Keycloak al arrancar.

En Kubernetes los servicios arrancarán con `DB_MIGRATIONS_RUN=false`. En Compose no cambia nada:
la variable vale `true` por defecto y cada servicio migra al arrancar, como antes.

### Limitación: datos fijados a un nodo

Los tres StatefulSets llevan `nodeAffinity` al nodo server (`k3d-techstore-server-0`). Tienen
una sola réplica y un volumen `local-path`, que es un directorio de ese nodo. Consecuencias:

- Si cae un nodo agent, los datos no se ven afectados.
- Si cae el nodo server, PostgreSQL, RabbitMQ y Redis quedan Pending y **no se reprograman en
  otro nodo**: el volumen no puede seguirlos. Vuelven, con sus datos, cuando el nodo regresa.
- Reiniciar el pod o `k3d cluster stop/start` conserva los datos. `make k8s-down` los borra.

La alta disponibilidad de datos queda fuera del alcance. La mejora natural son operadores con
réplicas y almacenamiento replicado: CloudNativePG para PostgreSQL, el RabbitMQ Cluster Operator
(colas quorum) y Redis con Sentinel.

### Comprobación

```bash
make k8s-data-test
```

Lanza un pod cliente (`tls-client`) en el namespace y comprueba, entre otras cosas:

| Comprobación                                                     | Resultado esperado   |
| ---------------------------------------------------------------- | -------------------- |
| `psql` con `sslmode=verify-full` y la CA de TechStore            | conecta (TLS 1.3)    |
| `psql` con `verify-full` y una CA ajena con el mismo nombre      | rechazado            |
| `psql` con `sslmode=disable`                                     | rechazado            |
| `openssl s_client` a `rabbitmq:5671` validando cadena y nombre   | verifica             |
| Lo mismo con la CA ajena                                         | rechazado            |
| Puertos en claro de RabbitMQ (5672 y 15692)                      | cerrados             |
| Cinco bases y migraciones registradas en las cuatro de servicios | presentes            |
| Exchange, 45 colas durables y 11 bindings                        | presentes            |
| Usuario generado de RabbitMQ / usuario `guest`                   | entra / no existe    |
| Redis con contraseña / sin contraseña                            | responde / rechazado |

## Servicios y frontends

`base/apps/services.yaml` y `base/apps/frontends.yaml` definen un Deployment, un Service y un
PodDisruptionBudget por componente; el código y las variables son los de Compose.

| Componente                                | Puertos                    | Réplicas (dev / lite) | Consume de RabbitMQ                           |
| ----------------------------------------- | -------------------------- | --------------------- | --------------------------------------------- |
| catalog (Go)                              | HTTPS 8080                 | 2 / 1                 | no                                            |
| inventory (Go)                            | gRPC+TLS 50051, HTTPS 8081 | 1 / 1                 | `inventory.*`                                 |
| order (NestJS)                            | HTTPS 3000                 | 2 / 1                 | `order.*`                                     |
| payment (NestJS)                          | HTTPS 3000                 | 1 / 1                 | `payment.*`                                   |
| notification (NestJS)                     | HTTPS 3000                 | 1 / 1                 | `notification.email` y una cola efímera (SSE) |
| shell (nginx)                             | HTTPS 8443                 | 2 / 1                 | no                                            |
| mfe-catalog, mfe-cart, mfe-orders (nginx) | HTTPS 8443                 | 1 / 1                 | no                                            |

- **Configuración**: ConfigMaps generados en `base/apps/kustomization.yaml` (`services-common` y
  uno por servicio, con los valores por defecto de `.env.example`). Llevan un sufijo con el hash
  del contenido: al cambiar un valor, los Deployments se reinician solos. El `iss` de Keycloak
  sale de `techstore-public` (depende de `PUBLIC_HOST`).
- **Credenciales**: por `secretKeyRef` a los Secrets copiados de `techstore-data`. `AMQP_URL` y
  `REDIS_URL` se componen en el pod con `$(VAR)`; no hay contraseñas en los manifiestos.
- **Nombres**: PostgreSQL, RabbitMQ y Redis por su FQDN (`*.techstore-data.svc.cluster.local`,
  que está en los SAN); entre servicios, por nombre corto (`catalog`, `inventory`).
- **Probes**: `startupProbe`, `readinessProbe` y `livenessProbe` contra el `/health` HTTPS de
  cada componente. `/health` comprueba las dependencias (base, Redis, RabbitMQ): si una cae, el
  pod sale del Service a los 20 s y solo se reinicia si sigue fallando 2 minutos.
- **Recursos**: requests y limits en todos los contenedores (Go 50m/48Mi–500m/128Mi, NestJS
  100m/160Mi–500m/384Mi, nginx 10m/24Mi–200m/64Mi).
- **Datos de demostración**: los Jobs `seed-catalog` y `seed-inventory` (los mismos comandos
  `seed` de `make seed`, idempotentes) corren en cada despliegue; el de Inventory reintenta
  hasta que Catalog responde.
- **Trazas**: apagadas (sin `OTEL_EXPORTER_OTLP_ENDPOINT`) hasta desplegar Jaeger.

### Endurecimiento de los pods

Todos los pods de `techstore-apps` (y los de Kong y el WAF):

- `runAsNonRoot` con UID numérico: 65532 (Go, distroless), 1000 (Node), 101 (nginx), 1001 (Kong);
- `readOnlyRootFilesystem: true`; lo que necesita escribir va a volúmenes `emptyDir` con
  límite de tamaño: `/tmp` y, en nginx, `/run` (PID) y `/var/cache/nginx`;
- `allowPrivilegeEscalation: false`, `capabilities: drop: [ALL]` y seccomp `RuntimeDefault`;
- sin token de ServiceAccount (`automountServiceAccountToken: false`) y sin variables de entorno
  de otros Services (`enableServiceLinks: false`);
- imágenes con versión fija: `techstore/<nombre>:<versión>-<commit>`, nunca `:latest`.

`make k8s-test` lo comprueba sobre los pods en ejecución, no sobre los manifiestos.

### Réplicas, reparto y PodDisruptionBudget

- `topologySpreadConstraints` por `kubernetes.io/hostname` con `maxSkew: 1`: las réplicas se
  reparten entre los 3 nodos. Es `ScheduleAnyway` para que, si cae un nodo, los pods se puedan
  reprogramar en los que quedan.
- Un PodDisruptionBudget por Deployment con `maxUnavailable: 1`: un drenaje de nodo saca como
  mucho un pod de cada componente a la vez (con 2 réplicas siempre queda una sirviendo) y no
  se bloquea en el overlay `lite`, donde hay una sola.
- Despliegues con `maxSurge: 1` y `maxUnavailable: 0`: la réplica nueva tiene que estar lista
  antes de retirar una vieja.

### Consumidores de RabbitMQ con varias réplicas

- **Competing consumers**: todas las réplicas de un servicio consumen de las mismas colas
  durables (`inventory.order-created`, `order.payment-approved`, …), así que RabbitMQ entrega
  cada mensaje a una sola. Con 3 réplicas, cada cola tiene 3 consumidores.
- **Idempotencia**: la entrega es "al menos una vez", así que un evento puede repetirse. Cada
  consumidor registra el `eventId` en `processed_events` dentro de la misma transacción que su
  efecto; un duplicado no vuelve a reservar stock, cobrar ni cambiar el pedido. Notification
  deduplica el correo en Redis (`SET NX`).
- **Outbox**: el relay lee con `FOR UPDATE SKIP LOCKED`, de modo que dos réplicas de Order no
  publican la misma fila a la vez.
- **SSE**: cada réplica de Notification recibe todos los eventos en una cola efímera propia,
  porque el cliente puede estar conectado a cualquiera.

`tests/e2e/k8s-replicas.e2e.mjs` (parte de `make k8s-test`) escala Order e Inventory a 3
réplicas, comprueba 3 consumidores por cola, lanza 12 pedidos en paralelo y cuenta en las bases:
12 pedidos CONFIRMED, 12 reservas, 12 pagos y el stock 12 unidades menor. Después marca como no
publicados los eventos de esos pedidos en el Outbox (se republican con el mismo `eventId`) y
verifica que nada cambia y que las colas de mensajes muertos siguen vacías. Al final devuelve
las réplicas a su valor.

### Pruebas contra el clúster

```bash
make k8s-test                 # humo + Playwright una vez
K8S_E2E_RUNS=3 make k8s-test  # Playwright tres veces seguidas
```

Playwright necesita Chromium una vez: `pnpm --filter @techstore/e2e exec playwright install chromium`.

| Bloque     | Qué cubre                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| Estado     | Réplicas listas, reparto entre nodos, endurecimiento de los pods, imágenes con versión y PodDisruptionBudgets          |
| Entrada    | Las 14 pruebas de `make k8s-edge-test`                                                                                 |
| Saga       | Compra CONFIRMED, pago rechazado y límite → CANCELLED, stock por gRPC y eventos SSE                                    |
| Réplicas   | La prueba de consumidores descrita arriba                                                                              |
| App móvil  | Login PKCE de `techstore-mobile`, `/api/auth/me`, catálogo, compra y cancelación en vivo (cabeceras de Android)        |
| Playwright | Registro y login en Keycloak, catálogo, compra CONFIRMED en vivo, stock insuficiente → CANCELLED, caída de cada remote |

- Son las mismas pruebas de Compose con `E2E_STACK=k8s`: "apagar" un microfrontend es escalar su
  Deployment a 0. El navegador confía solo en los certificados públicos de `edge-tls` y
  `keycloak-tls` (por su clave pública, sin ignorar errores TLS).
- La comprobación de métricas `client_platform` en Prometheus se omite hasta desplegar la
  observabilidad.
- **App móvil**: con `PUBLIC_HOST=localhost` el clúster usa los mismos puertos que Compose
  (443 y 8180), así que el celular por USB funciona igual con `make mobile-android-reverse`,
  sin recompilar la app. En modo LAN la app necesita `EXPO_PUBLIC_API_URL` y
  `EXPO_PUBLIC_KEYCLOAK_ISSUER` con la IP.
- Si un Service se crea cuando Kong ya estaba en marcha, Kong puede responder un 500 puntual
  hasta que caduque su caché negativa de DNS (segundos). No ocurre en un despliegue desde cero.

## Observabilidad (Prometheus, Alertmanager y Grafana)

`make k8s-deploy` instala **kube-prometheus-stack** con Helm en `monitoring` (chart fijado en
`KPS_CHART_VERSION`, hoy 94.5.0; valores en `deploy/k8s/platform/kube-prometheus-stack-values.yaml`)
y aplica el componente `deploy/k8s/components/observability`.

- **Bajo consumo**: una réplica de cada pieza, retención de 6 h (1 GB como máximo) en un
  `emptyDir`, scrape cada 15 s, sin las reglas genéricas del chart y sin scrapes del plano de
  control (en k3s es un solo proceso). En total, alrededor de 1,1 GiB de RAM.
- **Overlay `lite`**: no la despliega. `K8S_OBSERVABILITY=true make k8s-deploy` la añade.

### Qué se scrapea

| Job                           | Origen                                                     | Transporte                 |
| ----------------------------- | ---------------------------------------------------------- | -------------------------- |
| `services`                    | catalog, inventory, order, payment, notification           | HTTPS, CA de TechStore     |
| `kong`                        | Status API de Kong (8100)                                  | HTTPS, CA de TechStore     |
| `rabbitmq`, `rabbitmq-queues` | plugin `rabbitmq_prometheus` (15691)                       | HTTPS, CA de TechStore     |
| `postgres`, `redis`           | postgres-exporter y redis-exporter (`techstore-data`)      | HTTPS, CA de TechStore     |
| `waf`                         | nginx-prometheus-exporter, sidecar de cada réplica del WAF | HTTPS, CA de TechStore     |
| `waf-responses`               | waf-log-exporter (códigos de estado por syslog)            | HTTPS, CA de TechStore     |
| `kubelet`                     | kubelet y cAdvisor de los 3 nodos (CPU y memoria por pod)  | HTTPS, CA del clúster      |
| `keycloak`                    | interfaz de gestión (9000)                                 | HTTP dentro del clúster    |
| `node-exporter`               | los 3 nodos                                                | HTTP dentro del clúster    |
| `kube-state-metrics`, `kps-*` | estado de los objetos y el propio stack                    | HTTP(S) dentro del clúster |

- Cada ServiceMonitor HTTPS valida el certificado con `tlsConfig.ca` (ConfigMap `techstore-ca`
  de su namespace) y `serverName`. **No hay `insecureSkipVerify` en ningún scrape**: el del
  kubelet, que el chart trae activado, se cambió por la CA del clúster (`kube-root-ca.crt`).
- Los servicios conservan el job `services` y la etiqueta `service` de Compose, así que las
  reglas y los dashboards son los mismos ficheros, sin copia.
- En HTTP quedan Keycloak (como en Compose, decisión 103) y los componentes del propio chart;
  nada de eso sale del clúster.

### Alertas

- Las reglas de Compose (`infra/prometheus/rules/alerts.yml` y `recording.yml`) se convierten en
  `PrometheusRule` en cada despliegue: el contenido del fichero pasa a ser el `spec`.
- `rules-kubernetes.yaml` añade `PodCrashLooping`, `NodeNotReady`, `DeploymentReplicasMismatch`
  y `HPAMaxedOut` (métricas de kube-state-metrics).
- Alertmanager enruta todo al webhook de **alert-logger** (`https://alert-logger:8443/alerts`,
  validado con la CA), que registra cada alerta en JSON:
  `kubectl -n monitoring logs deployment/alert-logger`.

### Dashboards

Grafana carga con su sidecar los ConfigMaps etiquetados `grafana_dashboard`: los cinco de
`infra/observability/grafana/dashboards` y `TechStore · Kubernetes` (nodos, pods, réplicas y
HPA). Los dos paneles de contenedores del dashboard de infraestructura dependen de nombres de
Docker Compose y aquí quedan vacíos; su equivalente está en el de Kubernetes.

```bash
make k8s-grafana   # http://localhost:3300
kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d
```

### /metrics no sale del clúster

Prometheus, Alertmanager y Grafana son Services `ClusterIP` sin Ingress: solo se llega con
`kubectl port-forward` (a 127.0.0.1). El WAF sigue respondiendo 404 a cualquier ruta `/metrics`.

### Comprobación

| Prueba                 | Resultado esperado                                                   |
| ---------------------- | -------------------------------------------------------------------- |
| Targets                | 33 en `up`, 16 jobs, los 5 servicios y los 3 nodos                   |
| TLS                    | ningún `insecure_skip_verify`; todo job HTTPS con CA                 |
| Reglas                 | las de TechStore y las 4 de Kubernetes, todas en estado `ok`         |
| Dashboards             | los 6 cargados; tras una compra, todas sus consultas devuelven datos |
| `/metrics` desde fuera | 404 (o el `index.html` del Shell), nunca métricas                    |
| `make k8s-alert-test`  | `ServiceDown` de Payment en `firing` y registrada por alert-logger   |

Pendiente: las trazas (Jaeger) y la comprobación de `client_platform` de las pruebas móviles
siguen desactivadas en el clúster.
