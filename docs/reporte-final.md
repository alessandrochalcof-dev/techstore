# Reporte final — TechStore

Estado al cierre de la migración de seguridad (Keycloak + TLS + WAF). Verificación desde cero
(`make clean && make certs && make up && make seed`):

| Comprobación                                                                        | Resultado                                     |
| ----------------------------------------------------------------------------------- | --------------------------------------------- |
| Login y registro por Keycloak (OIDC + PKCE) desde el Shell                          | ✅ Playwright                                 |
| Compra con CONFIRMED en vivo (SSE, sin recargar)                                    | ✅ Playwright                                 |
| Stock insuficiente → CANCELLED con motivo                                           | ✅ Playwright                                 |
| Remote caído (catálogo, carrito, pedidos) sin romper el resto                       | ✅ Playwright                                 |
| WAF bloquea SQLi (`' OR 1=1--`) y XSS (`<script>`) con 403                          | ✅ `make security`                            |
| TLS rechaza clientes sin la CA (Postgres, RabbitMQ, gRPC, HTTPS) y sin TLS          | ✅ `make security`                            |
| Ningún puerto interno expuesto (solo WAF 80/443 y Keycloak 8180)                    | ✅ `make security`                            |
| Unitarias + contrato (16 paquetes), integración (5 servicios), E2E (42 pruebas), k6 | ✅ `make test`, `make load` (100 % de checks) |
| Playwright 3 veces seguidas (intermitencias)                                        | ✅ 3/3 (11/11 cada una)                       |
| OWASP ZAP baseline contra https://localhost                                         | ✅ 0 alertas altas (`docs/zap-reporte.html`)  |

## Requisito del docente → dónde se cumple

| Requisito                | Dónde se cumple                                                                                                                                                                                                                                     | Cómo se prueba                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **WAF**                  | `infra/waf/` (ModSecurity v3 + OWASP CRS 4 en nginx), servicio `waf` en `infra/docker-compose.yml`: único punto público (443; 80 → 301), modo bloqueo, reglas propias (métodos, tamaño), cabeceras de seguridad                                     | `tests/e2e/security.e2e.mjs`; ZAP baseline                                                   |
| **TLS de punta a punta** | `infra/certs/generate.sh` (CA + un certificado por componente); navegador→WAF, WAF→Kong/SPAs, Kong→servicios, servicios→Keycloak (JWKS), PostgreSQL (`verify-full`, `pg_hba` sin TCP en claro), RabbitMQ (solo amqps), gRPC Order→Inventory con TLS | `tests/e2e/tls.e2e.mjs`, `security.e2e.mjs`                                                  |
| **Keycloak (OIDC)**      | `infra/keycloak/realm-techstore.json` (realm, roles `admin`/`customer`, cliente público `techstore-web` con PKCE); Shell con `oidc-client-ts` (`apps/shell/src/auth/oidc.ts`), token en memoria y renovación silenciosa                             | Playwright (`frontend.e2e.mjs`, `shop.e2e.mjs`)                                              |
| **JWT RS256**            | Tokens del realm firmados RS256; Kong (`gateway/kong.yml`, plugin jwt con la clave pública del realm); servicios revalidan con la JWKS: `packages/auth-nest` (Guards NestJS) y `packages/auth-go` (Go, también en gRPC)                             | `security.e2e.mjs` (expirado, manipulado, otra clave, otro realm → 401); unitarias de guards |
| Guards / roles           | `JwtAuthGuard` + `RolesGuard` + `@Roles` (NestJS); `Validator.Require("admin")` (Go)                                                                                                                                                                | unitarias e integración de cada servicio                                                     |
| Defensa en profundidad   | WAF → Kong → servicio: cada capa valida por su cuenta (ver `docs/seguridad.md`)                                                                                                                                                                     | E2E                                                                                          |

## Qué quedó simulado

- **Pagos**: no hay pasarela real; Payment decide por token de prueba (`tok_visa` aprueba,
  `tok_chargeDeclined` / `tok_insufficientFunds` rechazan) y por importe máximo.
- **Correo**: Notification registra el correo en un log JSON; no se envía nada.
- **Certificados**: CA local de desarrollo (`make certs`), no una CA pública; el navegador debe
  confiar en `infra/certs/ca.crt`.
- **Usuarios de prueba**: los crea el realm importado con contraseñas del `.env`.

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
- **CI**: el workflow se dispara en `push` a `main` y en pull requests; el repositorio usa
  `master` como rama base, así que en GitHub corre en los PR (o renombrando la rama).
