// Variables para la prueba de integración: usa una BD aislada `auth_test` en el Postgres de `make up`.
process.env.DB_HOST ??= 'localhost';
process.env.DB_PORT ??= process.env.POSTGRES_PORT ?? '5432';
process.env.DB_USER ??= process.env.POSTGRES_USER ?? 'techstore';
process.env.DB_PASSWORD ??= process.env.POSTGRES_PASSWORD ?? 'change_me';
process.env.DB_NAME = 'auth_test';
process.env.JWT_SECRET ??= 'e2e-access-secret';
process.env.JWT_REFRESH_SECRET ??= 'e2e-refresh-secret';
process.env.LOG_LEVEL = 'silent';
