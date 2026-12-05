# Seguridad de TechStore

Defensa en profundidad: cada capa protege algo distinto y ninguna confía ciegamente en la
anterior.

## Flujo

```mermaid
flowchart LR
    M[App móvil<br/>Android · iOS] -- "HTTPS (CA local solo en debug)" --> W
    M -- "OIDC: Code + PKCE<br/>navegador del sistema" --> KC
    B[Navegador] -- "HTTPS 443<br/>(80 → 301)" --> W[WAF<br/>nginx + ModSecurity + OWASP CRS]
    B -- "HTTPS 8180<br/>OIDC: Code + PKCE" --> KC[Keycloak<br/>realm techstore]
    W -- "HTTPS (CA local)" --> S[Shell y remotes<br/>/ y /mfe/*]
    W -- "HTTPS / grpcs (CA local)" --> K[Kong<br/>valida JWT RS256]
    K -- "HTTPS / grpcs + tls_verify" --> SV[Catalog · Order · Notification · Inventory]
    SV -- "Guards: JWKS de Keycloak<br/>(HTTPS)" --> KC
    SV -- "verify-full" --> PG[(PostgreSQL<br/>BD por servicio)]
    SV -- "amqps 5671" --> MQ[(RabbitMQ)]
    O[Order] -- "gRPC + TLS" --> I[Inventory]
```

Puertos publicados en el host: **solo** el WAF (80, 443) y Keycloak (8180). Grafana, Prometheus
y Jaeger escuchan en `127.0.0.1` (herramientas de desarrollo). Kong, los servicios, las SPAs,
PostgreSQL, RabbitMQ y Redis solo existen en la red de Docker.

## Qué protege cada capa

| Capa                            | Protege                                                                                                                         | Cómo                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **WAF** (`infra/waf`)           | Las **peticiones HTTP/HTTPS** que entran: inyección SQL, XSS, métodos y tamaños anómalos, escáneres. Es el único punto público. | ModSecurity v3 + OWASP CRS 4 (paranoia 1, umbral de anomalía 5) en modo bloqueo. Reglas propias: solo `GET HEAD POST PUT DELETE OPTIONS` (otro método → 405) y cuerpo ≤ 1 MiB (→ 413). Cabeceras: HSTS, CSP, `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`. HTTP → HTTPS (301).                                   |
| **TLS** (`infra/certs`)         | El **cifrado e integridad en tránsito** en todos los saltos, y que cada cliente hable con quien cree.                           | CA local; cada componente tiene su certificado (SAN = nombre del servicio + `localhost`). Todos los clientes validan CA **y** nombre: Postgres `verify-full` (y `pg_hba` rechaza TCP sin TLS), RabbitMQ solo `amqps`, gRPC con TLS, Kong `tls_verify`, WAF `proxy_ssl_verify`. Prohibido `rejectUnauthorized:false`/`InsecureSkipVerify`. |
| **Keycloak** (`infra/keycloak`) | La **identidad y la autenticación**: quién es el usuario y qué roles tiene.                                                     | OIDC, Authorization Code + PKCE (cliente público `techstore-web`); el navegador nunca entrega la contraseña a la app. Tokens RS256 (`iss` fijo, `aud` = `techstore-api`, 15 min).                                                                                                                                                         |
| **Kong** (`gateway`)            | Primera validación del token y límites de uso.                                                                                  | Plugin jwt (firma RS256 con la clave del realm, `iss`, `exp`), rate limiting, tamaño de petición, correlation-id.                                                                                                                                                                                                                         |
| **Servicios**                   | **Autorización** y defensa en profundidad: no confían en que la petición venga de Kong.                                         | Guards (NestJS) y `authgo` (Go) revalidan el JWT con la JWKS (firma, `iss`, `aud`, `exp`) y los roles; Inventory valida también en gRPC. El token nunca viaja en la query string.                                                                                                                                                         |

## WAF: puesta en marcha y exclusiones

1. Se arrancó con `WAF_RULE_ENGINE=DetectionOnly` y se ejecutó toda la suite e2e (login OIDC,
   compras con cuerpos JSON, cabecera `Authorization: Bearer`, SSE, gRPC, carga de remotes).
2. En los logs de auditoría (JSON, salida del contenedor `waf`) **solo** dispararon reglas las
   peticiones de ataque de las pruebas (942100, 941100, 941110…). Cuerpos JSON, tokens JWT y la
   cabecera Authorization no generaron falsos positivos en paranoia 1.
3. Única exclusión necesaria (`REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf`, regla 1000200):
   la ruta gRPC de demostración `/techstore.inventory.v1.InventoryService/` desactiva la
   inspección del cuerpo (protobuf binario) y la regla **920420** (Content-Type
   `application/grpc` no permitido). Se comprobó que sin ella la llamada recibe 403. La URL y las
   cabeceras se siguen inspeccionando, y Kong e Inventory validan el JWT.
4. Se pasó a bloqueo (`WAF_RULE_ENGINE=On`, valor por defecto del compose).

Para revisar falsos positivos en el futuro:

```bash
WAF_RULE_ENGINE=DetectionOnly make up     # o edita .env
docker compose --env-file .env -f infra/docker-compose.yml logs waf | grep '"transaction"'
```

Toda exclusión nueva va en ese archivo, con un ID del rango 1000000–1000999 y un comentario con el
falso positivo que evita; preferir `ctl:ruleRemoveTargetById` (quitar un argumento de una regla)
antes que desactivar una regla completa.

### CSP y Module Federation

`default-src 'self'; script-src 'self'` funciona porque el Shell y los remotes se sirven bajo el
mismo origen (`/mfe/<remote>/remoteEntry.js`, `publicPath` fijo en Webpack). `connect-src` y
`frame-src` incluyen Keycloak (peticiones OIDC e iframe de renovación silenciosa, que vuelve a
`/auth/silent-callback`, por eso `frame-src 'self'`). `style-src` necesita `'unsafe-inline'`
porque `style-loader` inyecta los estilos de Tailwind como `<style>`.

## Login con Google (identity brokering)

Keycloak es el único emisor de tokens. Google solo autentica al usuario ante Keycloak:

```mermaid
sequenceDiagram
  autonumber
  actor U as Usuario
  participant S as Shell
  participant KC as Keycloak
  participant G as Google
  U->>S: Iniciar sesión
  S->>KC: Authorization Code + PKCE (cliente techstore-web)
  U->>KC: elige «Google»
  KC->>G: OIDC (client_id de Google, scope openid profile email)
  U->>G: se autentica en Google
  G-->>KC: /realms/techstore/broker/google/endpoint?code=…
  KC->>G: canjea el code (GOOGLE_CLIENT_SECRET) y valida el id_token de Google
  KC->>KC: filtro email_verified=true · primer login: crea o vincula el usuario
  KC-->>S: code → token RS256 de Keycloak (mismo iss, aud, roles)
```

- **Mismo token que con cuenta local.** La app nunca recibe tokens de Google. Keycloak emite su
  token RS256 con la clave del realm, `iss` = `https://localhost:8180/realms/techstore`,
  `aud` = `techstore-api` y `realm_access.roles`. Por eso Kong y los Guards lo validan igual, y
  React, Kong y los servicios no cambian.
- **Rol por defecto.** Un usuario nuevo creado desde Google recibe `default-roles-techstore`,
  que incluye `customer`.
- **Vinculación segura de cuentas.** El IdP `google` tiene el filtro `email_verified=true`
  (`filteredByClaim`): Keycloak rechaza el login si Google no marca el correo como verificado,
  antes de crear o vincular nada. El flujo propio `techstore first broker login` hace esto:
  - `idp-create-user-if-unique`: crea el usuario si el correo es nuevo;
  - si no, `idp-auto-link`: vincula la identidad de Google al usuario existente con ese correo.

  Como solo llegan a ese paso los correos verificados por Google, la vinculación automática
  nunca ocurre con un correo no verificado. `trustEmail` marca el correo como verificado en
  Keycloak, porque Google ya lo verificó.

- **Secretos.** El realm JSON solo tiene los marcadores `${GOOGLE_CLIENT_ID:}` y
  `${GOOGLE_CLIENT_SECRET:}`; los valores vienen del `.env`, que no se versiona. Con
  `GOOGLE_LOGIN_ENABLED=false` (por defecto) el proveedor queda desactivado y no aparece en el
  login.
- **Red y cabeceras.** Keycloak necesita salida HTTPS a `accounts.google.com`,
  `oauth2.googleapis.com` y `www.googleapis.com`. La CSP del WAF no interviene: el paso a
  Keycloak y a Google son navegaciones de nivel superior, y la página de login la sirve
  Keycloak con sus propias cabeceras. Verificado con Playwright: el botón «Google» lleva a
  `accounts.google.com/o/oauth2/v2/auth` con
  `redirect_uri=https://localhost:8180/realms/techstore/broker/google/endpoint`, sin bloqueos
  de CSP.

## Escaneo OWASP ZAP (baseline)

`docs/zap-reporte.html`: `zap-baseline.py` contra `https://localhost` (imagen
`zaproxy/zap-stable`; `ghcr.io` no era accesible desde el entorno). Resultado: **0 alertas de
riesgo alto**, 59 comprobaciones superadas. Alertas restantes, aceptadas:

| Alerta                                   | Riesgo      | Motivo                                                                                                                                          |
| ---------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| CSP: `style-src 'unsafe-inline'` (10055) | Medio       | Lo exige `style-loader`. El riesgo es acotado: `script-src` no admite inline. Se elimina extrayendo el CSS a archivos (`MiniCssExtractPlugin`). |
| Modern Web Application (10109)           | Informativo | Es una SPA: ZAP lo indica para sugerir el spider AJAX.                                                                                          |
| Re-examine Cache-control (10015)         | Informativo | `index.html` y `remoteEntry.js` usan `no-cache` a propósito (apuntan a chunks con hash, que sí son `immutable`).                                |

```bash
docker run --rm --network host -v "$PWD/docs:/zap/wrk:rw" zaproxy/zap-stable \
  zap-baseline.py -t https://localhost -r zap-reporte.html -I
```

## App móvil: confianza en la CA local (solo en desarrollo)

La CA de `infra/certs` es de desarrollo, así que el sistema no la conoce. La app la acepta **solo en
builds de desarrollo**, sin desactivar la verificación de certificados (prohibidos
`insecure_skip_verify`, `rejectUnauthorized: false` y similares). Al celular o al simulador solo
viaja `ca.crt` (público); `ca.key` nunca sale del PC ni entra al repo.

| Plataforma      | Cómo se confía                                                                                                                                                                                                                                                                                                                                                | Por qué solo en desarrollo                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android         | Se instala `ca.crt` como **certificado de usuario** (Ajustes → Seguridad → Cifrado y credenciales). El plugin `plugins/with-android-network-security.js` genera `network_security_config.xml`: las CA de usuario solo se aceptan dentro de `<debug-overrides>`, y HTTP en claro solo hacia `localhost` (Metro). Lo comprueba `test/network-security.test.ts`. | En la build **release**, la configuración solo admite CA del sistema y nada en claro: una CA instalada por el usuario (o por malware) no sirve para interceptar la app en producción. |
| iOS (simulador) | `xcrun simctl keychain booted add-root-cert infra/certs/ca.crt` la añade al llavero **de ese simulador**. ATS queda activo (`NSAllowsArbitraryLoads: false`); solo `NSAllowsLocalNetworking` para Metro en desarrollo. Lo comprueba `test/ios-config.test.ts`.                                                                                                | El certificado vive solo en el simulador de desarrollo. En producción el servidor usaría un certificado de una CA pública y la app no necesitaría ninguna excepción.                  |

Los tokens de la app se guardan en `expo-secure-store` (Keystore en Android, Keychain en iOS), nunca
en AsyncStorage. El login usa el navegador del sistema (Custom Tabs / `ASWebAuthenticationSession`) con
PKCE: la app nunca ve la contraseña. El SSE lleva el token en `Authorization`, nunca en la URL.

## Por qué `/metrics` no es público

Las métricas revelan topología, versiones, rutas, volúmenes de pedidos y errores: información útil
para un atacante (reconocimiento) y, en algunos exporters, costosa de generar (posible DoS).

- **WAF**: responde 404 a cualquier ruta que sea o termine en `/metrics`.
- **Kong**: una ruta regex de alta prioridad devuelve 404 para `/metrics` aunque el WAF fallara
  (defensa en profundidad).
- **Red**: los servicios y exporters no publican puertos; Prometheus los scrapea por la red interna
  de Docker con TLS (`ca_file`).
- **Herramientas**: Prometheus (9090), Alertmanager (9093) y Grafana (3300) solo escuchan en
  `127.0.0.1` del equipo de desarrollo.
- Lo verifican `make security` y `make metrics-check`.

## Pruebas automatizadas

- `tests/e2e/security.e2e.mjs`: SQLi (`' OR 1=1--`) y XSS (`<script>`) en `/api/products` → 403
  del WAF (también SQLi en un cuerpo JSON); métodos no usados → 405; cuerpo > 1 MiB → 413;
  HTTP → 301 a HTTPS; cabeceras de seguridad; token expirado (firma válida, cliente
  `techstore-tests-expiry` con tokens de 2 s), manipulado, firmado con otra clave o de otro realm
  → 401; ningún puerto interno accesible desde el host.
- `tests/e2e/tls.e2e.mjs` (corre dentro de la red): Postgres y RabbitMQ solo aceptan a quien
  valida con la CA local; `sslmode=disable` y `amqp://` en claro fallan; gRPC y HTTPS internos igual.

## Rotación de certificados

Los certificados de desarrollo duran 825 días y la CA 10 años; `infra/certs/generate.sh` (o
`make certs`) es idempotente y regenera lo que falte, esté firmado por otra CA o caduque en menos
de 30 días.

- **Renovar un certificado** (p. ej. Kong o el WAF): borra su carpeta y regenera, luego recrea
  solo ese contenedor (los demás confían en la misma CA, no hay que tocarlos):

  ```bash
  rm -rf infra/certs/waf && make certs
  docker compose --env-file .env -f infra/docker-compose.yml up -d --force-recreate waf
  ```

  Para Postgres y RabbitMQ igual (`postgres`, `rabbitmq`): sus clientes reconectan solos.
  Si renuevas el de Keycloak, recrea también Kong (descarga la clave del realm al arrancar).

- **Rotar la CA**: `rm infra/certs/ca.*` y `make certs` crea una CA nueva y **todos** los
  certificados; recrea el stack completo (`make down && make up`) y vuelve a importar
  `infra/certs/ca.crt` en el navegador/sistema.
- **Clave de firma del realm (JWT)**: se rota en Keycloak (Realm settings → Keys). Los servicios
  leen la JWKS y aceptan la nueva clave solos; Kong necesita reiniciarse para cargarla.
- Las llaves privadas (`infra/certs/**/tls.key`, `ca.key`) nunca se versionan (`.gitignore`).
