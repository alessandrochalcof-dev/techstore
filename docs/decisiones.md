# Decisiones

| #   | Decisión                                                                                                                          | Motivo                                                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1   | `docker-compose.yml` en la raíz solo hace `include` de `infra/docker-compose.yml`.                                                | Cumple "todo con `docker compose up`" y mantiene la infra en `infra/`.       |
| 2   | Bases creadas con un script en `docker-entrypoint-initdb.d`.                                                                      | Mecanismo estándar de la imagen oficial; se ejecuta solo con volumen vacío.  |
| 3   | Imágenes: `postgres:16-alpine`, `rabbitmq:3.13-management-alpine`, `redis:7-alpine` (AOF activado).                               | Versiones estables y ligeras.                                                |
| 4   | Eventos con sobre común (`eventId`, `type`, `version`, `occurredAt`, `correlationId`, `payload`).                                 | `eventId` habilita idempotencia; `version` permite evolucionar esquemas.     |
| 5   | Importes en céntimos (enteros).                                                                                                   | Evita errores de coma flotante.                                              |
| 6   | Paquete proto `techstore.inventory.v1`; Reserve/Release idempotentes por `order_id`.                                              | Versionado de API gRPC y reintentos seguros.                                 |
| 7   | Pruebas de paquetes TS con Vitest; ESLint 9 (flat config) + Prettier.                                                             | Opciones estándar actuales.                                                  |
| 8   | Kong valida JWT HS256 con un consumer cuyo `key` es el `iss` (`techstore-auth`); el servicio vuelve a validar con `JwtAuthGuard`. | Gateway como primera barrera y defensa en profundidad en el servicio.        |
| 9   | `kong.yml` usa marcadores de variables que `gateway/docker-entrypoint.sh` sustituye al arrancar.                                  | Kong DB-less no admite variables en el YAML; así no hay secretos en el repo. |
| 10  | Rutas: `/api/auth` pública (20 req/min por IP) y `/api/auth/me`, `/api/auth/users` con plugin jwt; global 300 req/min.            | Limita fuerza bruta en login sin afectar al resto.                           |
| 11  | Refresh token JWT con secreto propio; se guarda su hash argon2 y se rota en cada uso.                                             | Un refresh robado y ya usado deja de servir.                                 |
| 12  | El registro siempre crea `customer`; el admin se crea con `make seed` desde `ADMIN_EMAIL`/`ADMIN_PASSWORD`.                       | Evita escalada de privilegios por la API pública.                            |
| 13  | Migraciones TypeORM escritas a mano y ejecutadas al arrancar (`migrationsRun`).                                                   | Esquema versionado sin `synchronize`.                                        |
| 14  | Logs JSON con `nestjs-pino`; `correlationId` sale del header `X-Correlation-ID` (lo genera Kong) o de un UUID nuevo.              | Trazabilidad extremo a extremo.                                              |
| 15  | Prueba de integración contra la BD `auth_test` (se recrea en cada ejecución) en el Postgres de `make up`.                         | Prueba real sin ensuciar `auth_db`.                                          |
| 16  | Dockerfiles aceptan un secreto de build opcional `extra_ca` para redes con proxy TLS corporativo.                                 | Sin él, el build es el estándar.                                             |
