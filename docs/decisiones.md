# Decisiones

| #   | Decisión                                                                                            | Motivo                                                                      |
| --- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1   | `docker-compose.yml` en la raíz solo hace `include` de `infra/docker-compose.yml`.                  | Cumple "todo con `docker compose up`" y mantiene la infra en `infra/`.      |
| 2   | Bases creadas con un script en `docker-entrypoint-initdb.d`.                                        | Mecanismo estándar de la imagen oficial; se ejecuta solo con volumen vacío. |
| 3   | Imágenes: `postgres:16-alpine`, `rabbitmq:3.13-management-alpine`, `redis:7-alpine` (AOF activado). | Versiones estables y ligeras.                                               |
| 4   | Eventos con sobre común (`eventId`, `type`, `version`, `occurredAt`, `correlationId`, `payload`).   | `eventId` habilita idempotencia; `version` permite evolucionar esquemas.    |
| 5   | Importes en céntimos (enteros).                                                                     | Evita errores de coma flotante.                                             |
| 6   | Paquete proto `techstore.inventory.v1`; Reserve/Release idempotentes por `order_id`.                | Versionado de API gRPC y reintentos seguros.                                |
| 7   | Pruebas de paquetes TS con Vitest; ESLint 9 (flat config) + Prettier.                               | Opciones estándar actuales.                                                 |
