# Reporte final — TechStore

Estado al cierre de la fase F (Prometheus + app móvil) y de la fase K (Kubernetes, al final), sobre la migración de seguridad
(Keycloak + TLS + WAF). Verificación desde cero (`make clean && make certs && make up && make seed`;
`make down -v` no sirve porque make toma `-v` como `--version`):

| Comprobación                                                                            | Resultado                                                      |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Login y registro por Keycloak (OIDC + PKCE) desde el Shell                              | ✅ Playwright                                                  |
| Compra con CONFIRMED en vivo (SSE, sin recargar)                                        | ✅ Playwright                                                  |
| Stock insuficiente → CANCELLED con motivo                                               | ✅ Playwright                                                  |
| Remote caído (catálogo, carrito, pedidos) sin romper el resto                           | ✅ Playwright                                                  |
| WAF bloquea SQLi (`' OR 1=1--`) y XSS (`<script>`) con 403                              | ✅ `make security`                                             |
| TLS rechaza clientes sin la CA (Postgres, RabbitMQ, gRPC, HTTPS) y sin TLS              | ✅ `make security`                                             |
| Ningún puerto interno expuesto (solo WAF 80/443 y Keycloak 8180)                        | ✅ `make security`                                             |
| Unitarias + contrato (16 paquetes), integración (5 servicios), E2E (47 pruebas), k6     | ✅ `make test`, `make load` (100 % de checks)                  |
| Playwright 3 veces seguidas (intermitencias)                                            | ✅ 3/3 (`make e2e` completo, 47/47 cada una)                   |
| Prometheus: todos los targets `up` (`make metrics-check`)                               | ✅ 16/16                                                       |
| `promtool check config/rules` y `amtool check-config` (`make prom-check`)               | ✅ también en CI (job `prometheus`)                            |
| Alerta disparada y registrada (`make alert-test`: Inventory caído → ServiceDown)        | ✅ firing y resolved en Alertmanager y alert-logger            |
| Dashboards de Grafana con datos tras una compra (`make metrics-e2e`)                    | ✅ RED y Negocio, cada panel                                   |
| App móvil: Jest, lint, typecheck (`make mobile-check`) y APK de debug en CI             | ✅ 55/55; `mobile.yml` en verde                                |
| App móvil contra el stack como Android y como iOS (`make mobile-e2e`, `mobile-e2e-ios`) | ✅ 10/10 cada una; `client_platform` android/ios en Prometheus |
| Maestro en el celular Android (catálogo → compra → CONFIRMED; stock → CANCELLED)        | ✅ 2/2 en Xiaomi físico (fase M3)                              |
| App en el simulador de iOS                                                              | ⚠️ no ejecutado: requiere Mac (ver limitaciones)               |
| OWASP ZAP baseline contra https://localhost                                             | ✅ 0 alertas altas (`docs/zap-reporte.html`)                   |

## Requisito del docente → dónde se cumple

| Requisito                  | Dónde se cumple                                                                                                                                                                                                                                                                | Cómo se prueba                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| **WAF**                    | `infra/waf/` (ModSecurity v3 + OWASP CRS 4 en nginx), servicio `waf` en `infra/docker-compose.yml`: único punto público (443; 80 → 301), modo bloqueo, reglas propias (métodos, tamaño), cabeceras de seguridad                                                                | `tests/e2e/security.e2e.mjs`; ZAP baseline                                                                  |
| **TLS de punta a punta**   | `infra/certs/generate.sh` (CA + un certificado por componente); navegador→WAF, WAF→Kong/SPAs, Kong→servicios, servicios→Keycloak (JWKS), PostgreSQL (`verify-full`, `pg_hba` sin TCP en claro), RabbitMQ (solo amqps), gRPC Order→Inventory con TLS                            | `tests/e2e/tls.e2e.mjs`, `security.e2e.mjs`                                                                 |
| **Keycloak (OIDC)**        | `infra/keycloak/realm-techstore.json` (realm, roles `admin`/`customer`, cliente público `techstore-web` con PKCE); Shell con `oidc-client-ts` (`apps/shell/src/auth/oidc.ts`), token en memoria y renovación silenciosa                                                        | Playwright (`frontend.e2e.mjs`, `shop.e2e.mjs`)                                                             |
| **JWT RS256**              | Tokens del realm firmados RS256; Kong (`gateway/kong.yml`, plugin jwt con la clave pública del realm); servicios revalidan con la JWKS: `packages/auth-nest` (Guards NestJS) y `packages/auth-go` (Go, también en gRPC)                                                        | `security.e2e.mjs` (expirado, manipulado, otra clave, otro realm → 401); unitarias de guards                |
| Guards / roles             | `JwtAuthGuard` + `RolesGuard` + `@Roles` (NestJS); `Validator.Require("admin")` (Go)                                                                                                                                                                                           | unitarias e integración de cada servicio                                                                    |
| **React Native (Android)** | `apps/mobile` (Expo + RN, Expo Router, TanStack Query, Zustand); login PKCE con `techstore-mobile`; tokens en SecureStore; SSE en vivo; CA local solo en debug (`plugins/with-android-network-security.js`)                                                                    | Jest (`apps/mobile/test`), `make mobile-e2e`, Maestro (`apps/mobile/.maestro`) en celular físico, APK en CI |
| **React Native (iOS)**     | Mismo código; `app.json` (esquema `techstore://`, ATS activo, sin Face ID), API directa al WAF en el simulador; procedimiento en `apps/mobile/README.md`                                                                                                                       | `test/ios-config.test.ts`, `make mobile-e2e-ios`, prebuild de iOS; simulador pendiente de un Mac            |
| **Prometheus**             | `infra/prometheus/prometheus.yml`: 16 targets por red interna con TLS (`ca_file`); `client_platform` (web/android/ios/unknown) en cada petición; reglas de grabación; 4 dashboards en `infra/observability/grafana/dashboards`; `/metrics` sin ruta pública (WAF y Kong → 404) | `make metrics-check`, `make metrics-e2e`, `make prom-check`, `make security`                                |
| **Alertas**                | `infra/prometheus/rules/alerts.yml` (11 alertas) → Alertmanager (`infra/alertmanager`, agrupación e inhibición) → webhook HTTPS a `alert-logger`                                                                                                                               | `make alert-test`; `amtool check-config` en CI                                                              |
| Defensa en profundidad     | WAF → Kong → servicio: cada capa valida por su cuenta (ver `docs/seguridad.md`)                                                                                                                                                                                                | E2E                                                                                                         |

## Qué quedó simulado

- **Pagos**: no hay pasarela real; Payment decide por token de prueba (`tok_visa` aprueba,
  `tok_chargeDeclined` / `tok_insufficientFunds` rechazan) y por importe máximo.
- **Correo**: Notification registra el correo en un log JSON; no se envía nada.
- **Certificados**: CA local de desarrollo (`make certs`), no una CA pública; el navegador debe
  confiar en `infra/certs/ca.crt`.
- **Usuarios de prueba**: los crea el realm importado con contraseñas del `.env`.
- **Notificación de alertas**: Alertmanager envía cada alerta a `alert-logger`, que la registra en
  un log JSON (en lugar de correo, Slack o PagerDuty).
- **Plataforma iOS en la e2e**: sin Mac, `make mobile-e2e-ios` reproduce las peticiones de la app
  de iOS (cabeceras `X-Client-Platform: ios` y User-Agent de CFNetwork) contra el stack real.

## Limitaciones conocidas

- **Rotación de la clave del realm en Kong**: Kong OSS no lee la JWKS; usa la clave pública que
  descarga al arrancar. Tras rotar la clave en Keycloak hay que reiniciar Kong (decisión 100). Los
  servicios no tienen esta limitación.
- **Sin mTLS**: los servicios, Postgres y RabbitMQ no exigen certificado de cliente; un cliente
  que desactive a propósito la verificación podría conectarse cifrado (nunca en claro) si conoce
  las credenciales. La autorización sigue en usuario/contraseña y JWT (decisiones 89, 92).
- **CSP con `style-src 'unsafe-inline'`**: la exige `style-loader` (alerta media de ZAP,
  aceptada). Se elimina extrayendo el CSS con `MiniCssExtractPlugin`.
- **Keycloak fuera del WAF**: se publica directamente en 8180 (HTTPS) para no cambiar el `iss` ni
  aplicar reglas pensadas para la API a sus formularios.
- **Puertos internos en HTTP dentro de la red de Docker**: gestión y métricas de Keycloak (9000),
  cAdvisor, Jaeger (OTLP) y la consola de RabbitMQ; no se publican al host (decisión 103).
  Grafana, Prometheus y Jaeger solo escuchan en `127.0.0.1`.
- **iOS sin ejecutar en simulador**: no hubo un Mac disponible. La configuración está probada
  (prebuild de iOS, pruebas de Jest y e2e como iOS), pero faltan la ejecución en el simulador y las
  capturas de `docs/capturas/ios/`. El procedimiento está en `apps/mobile/README.md`.
- **iOS no se compila en CI**: necesita un runner macOS (más lento y con cuota aparte).
- **App móvil en desarrollo**: el celular necesita `adb reverse` por USB (puertos del PC) y la CA
  instalada como certificado de usuario; no hay build release firmada ni publicación en tiendas.
- **Login en Maestro**: el login en el navegador del sistema no se automatiza de forma estable; los
  flows parten de una sesión iniciada a mano (caduca tras 30 min sin uso).
- **Retención de Prometheus**: 7 días en un volumen local (`prometheus_data`); sin almacenamiento remoto ni
  alta disponibilidad de Prometheus/Alertmanager.
- **CI**: se dispara en `push` a `main`/`master`, en pull requests y a mano (`workflow_dispatch`).

## Kubernetes (k3d)

Cierre de la fase K (rama `feat/kubernetes`): el mismo sistema desplegado en un clúster k3d de 3
nodos. Guía completa, diagramas y resultados medidos en [kubernetes.md](kubernetes.md).

Verificación desde cero del 2026-12-07 sobre el commit que se fusiona, en una laptop con Windows 11
y Docker Desktop (WSL2, ~11,5 GiB), overlay `dev`:

```bash
make k8s-down && make k8s-up && make k8s-build && make k8s-deploy && make k8s-test
make k8s-security-check && make k8s-data-test && make k8s-edge-test && make k8s-monitor-test
make k8s-demo-rollout && make k8s-demo-failover && make k8s-demo-hpa
```

| Comprobación                                                                                                                     | Resultado    |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `make k8s-down`, `k8s-up`, `k8s-build`, `k8s-deploy` (clúster nuevo, todo desplegado)                                            | ✅           |
| `make k8s-test`: pods sanos y endurecidos, entrada, saga, réplicas, app móvil y Playwright                                       | ✅           |
| `make k8s-security-check`: NetworkPolicies con pods temporales, sin root, sin `:latest`, RBAC, Secrets                           | ✅           |
| `make k8s-data-test`: TLS verificado en PostgreSQL, RabbitMQ y Redis; rechazo sin la CA                                          | ✅           |
| `make k8s-edge-test`: HTTP → HTTPS, cabeceras, login PKCE, 401 sin token, 403 del WAF                                            | ✅           |
| `make k8s-monitor-test`: targets en `up` por HTTPS con la CA, reglas, dashboards con datos                                       | ✅           |
| `make k8s-demo-rollout`: 159 compras durante la actualización y el rollback de Order, 0 errores                                  | ✅           |
| `make k8s-demo-failover`: 118 de 136 compras aceptadas con un nodo detenido (18 fallidas)                                        | ✅           |
| `make k8s-demo-hpa`: réplicas totales de 6 a 9 bajo carga y de vuelta a 6; 2637 pedidos creados y 1 error 5xx de 2693 peticiones | ✅           |
| `make k8s-validate`: kustomize (3 variantes), kubeconform (560 recursos válidos), kube-linter (0 errores)                        | ✅           |
| `make k8s-scan`: imágenes propias con 0 CRITICAL y 0 HIGH                                                                        | ✅ (paso K6) |

Detalle de la caída de un nodo en esta ejecución: nodo detenido en el segundo 16 del bucle · NotReady en el 45 · réplicas completas en el 92.

| Fase                         | Resultado                 |
| ---------------------------- | ------------------------- |
| Hasta detectar el nodo caído | 11 aceptadas, 18 fallidas |
| Mientras se recrean los pods | 47 aceptadas, 0 fallidas  |
| Con las réplicas completas   | 45 aceptadas, 0 fallidas  |

Estado final de los pedidos de esa demo: `{"CONFIRMED":118}`.

No verificado en esta pasada: `make k8s-alert-test` (probado en el paso K5), el overlay `lite`
desplegado (solo se valida su `kustomize build`), el modo LAN (`PUBLIC_HOST` con una IP), la caída
del nodo server y el job `k8s-smoke` en GitHub Actions.

### Requisito del docente → dónde se cumple (Kubernetes)

| Requisito                    | Dónde se cumple                                                                                                                                                                                              | Cómo se prueba                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| **Kubernetes**               | Clúster k3d de 1 server + 2 agents (`deploy/k8s/scripts/cluster.sh`); manifiestos Kustomize en `deploy/k8s/base` con overlays `dev` y `lite`; Deployments, StatefulSets, Jobs, PDB y sondas                  | `make k8s-up k8s-build k8s-deploy k8s-test`; `make k8s-validate` (también en CI)    |
| **Ingress**                  | `deploy/k8s/base/edge/ingress.yaml`: Ingress de Traefik con TLS (`edge-tls`), 80 → HTTPS, reintento y `ServersTransport` que valida al WAF con la CA; entrypoint propio para Keycloak                        | `make k8s-edge-test`                                                                |
| **Autoescalado**             | `deploy/k8s/base/apps/autoscaling.yaml`: HPA por CPU para Order, Catalog y Kong (mínimo 2, `behavior` con estabilización); metrics-server de k3s; alerta `HPAMaxedOut`                                       | `make k8s-demo-hpa`                                                                 |
| **NetworkPolicies**          | `deploy/k8s/tools/netpol.py` (matriz) → `base/network-policies.yaml` y `components/observability/network-policies.yaml`: denegar todo + DNS + un permiso por flujo                                           | `make k8s-security-check` (pods temporales); `make k8s-netpol-test` (el CNI aplica) |
| **Prometheus en el clúster** | kube-prometheus-stack (versión fijada) en `monitoring`; `components/observability`: ServiceMonitors con TLS y la CA, PrometheusRules (las de Compose más 4 de Kubernetes), dashboards como ConfigMaps        | `make k8s-monitor-test`; `make k8s-alert-test`                                      |
| **WAF**                      | `deploy/k8s/base/edge/waf.yaml`: la misma imagen, plantilla y reglas que Compose (ModSecurity + OWASP CRS en bloqueo), 2 réplicas; todo el tráfico del Ingress pasa por él                                   | `make k8s-edge-test` (SQLi y XSS → 403); política de red: solo el Ingress llega     |
| **TLS**                      | cert-manager con la CA de TechStore (`base/*/certificates.yaml`): un certificado por componente; TLS verificado en cada salto, incluidos PostgreSQL (`verify-full`), RabbitMQ (amqps), Redis, gRPC y scrapes | `make k8s-data-test`; `make k8s-edge-test`; sin ningún `insecureSkipVerify`         |
| **Keycloak**                 | `deploy/k8s/base/identity/keycloak.yaml`: el mismo realm importado, `keycloak_db` en PostgreSQL, publicado por su entrypoint (8180) para conservar el `iss`; Kong recibe la clave por el Job `kong-config`   | `make k8s-edge-test` (login PKCE, `iss`, 401); Playwright en `make k8s-test`        |
| Seguridad del clúster        | Pod Security `restricted`, una ServiceAccount sin token por componente, Secrets generados al desplegar, Trivy                                                                                                | `make k8s-security-check`; `make k8s-scan`                                          |
| Actualización y resiliencia  | `maxSurge: 1` / `maxUnavailable: 0`, `preStop`, tolerations de 30 s, 2 réplicas repartidas                                                                                                                   | `make k8s-demo-rollout`; `make k8s-demo-failover`                                   |

### Qué quedó simulado (Kubernetes)

- **El clúster**: k3d ejecuta los tres «nodos» como contenedores de Docker en una sola máquina. Sirve
  para demostrar reparto, reprogramación y políticas, pero una avería de la laptop los tumba a
  todos. La «caída de un nodo» es un `docker stop` de un contenedor.
- **El balanceador**: el contenedor `serverlb` de k3d hace de balanceador externo; no hay un
  LoadBalancer de nube ni DNS público. Se entra por `localhost` o por la IP de la laptop.
- **El almacenamiento**: `local-path` es un directorio del nodo, no un disco replicado.
- **La nueva versión de la demo de rollout**: es la misma imagen con otro tag. El rolling update es
  real; el cambio de código, no.
- **La carga del HPA**: k6 desde la misma máquina, con pagos rechazados para no agotar el stock.
- **Certificados**: cert-manager emite con la CA local de desarrollo, no con una CA pública.
- Sigue simulado lo de las fases anteriores: pagos, correo y destino de las alertas.

### Limitaciones conocidas (Kubernetes)

- **Datos sin alta disponibilidad**: PostgreSQL, RabbitMQ y Redis tienen una réplica y un volumen
  local en el nodo server. Si ese nodo cae, la tienda se detiene hasta que vuelve.
- **Un solo plano de control**: sin el server no se reprograma nada ni escala el HPA.
- **Piezas de una réplica**: Keycloak, Traefik, CoreDNS y metrics-server. Si cae su nodo hay una
  interrupción parcial (sin Keycloak, los pods recién creados responden 401 unos 2 minutos). La
  demo de caída evita ese nodo.
- **Ventana de detección**: durante unos 20 s tras caer un nodo fallan algunas compras (entre 6 y
  16 en las pruebas), porque el salto WAF → Kong no reintenta. Los 20 s son un valor de
  demostración (`node-monitor-grace-period`); en producción sería más conservador.
- **Rate limiting de Kong**: ve la IP de los pods del WAF, no la del cliente, y cada réplica
  lleva su cuenta: actúa como un límite global aproximado.
- **Imágenes de terceros con vulnerabilidades**: Keycloak 26.4.7 (9 CRITICAL), RabbitMQ 3.13,
  `alpine/kubectl` y varios exporters. Están documentadas con la actualización recomendada, pero
  no se han cambiado de versión. `owasp/modsecurity-crs:nginx-alpine` es un tag móvil.
- **Secrets sin cifrar en reposo** en etcd; la mejora es el cifrado de k3s y Sealed Secrets o SOPS.
- **Credenciales de demostración**: con el `.env` de ejemplo, cinco credenciales usan el valor de
  `.env.example` (`make k8s-security-check` lo avisa).
- **Sin trazas**: Jaeger no se despliega en el clúster.
- **Escalado bajo carga**: en la demo del HPA hubo 1 respuesta 5xx entre 2693 peticiones mientras
  se añadían réplicas; no se investigó.
- **HPA solo por CPU**: el arranque de un proceso Node puede añadir réplicas de más durante unos
  minutos tras un despliegue.
- **No probado**: overlay `lite` desplegado, modo LAN, caída del nodo server y el job `k8s-smoke`
  de GitHub Actions.
