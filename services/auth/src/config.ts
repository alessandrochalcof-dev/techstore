export interface AppConfig {
  port: number;
  db: { host: string; port: number; user: string; password: string; name: string };
  jwt: {
    issuer: string;
    accessSecret: string;
    accessTtl: number;
    refreshSecret: string;
    refreshTtl: number;
  };
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`Falta la variable de entorno ${key}`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: Number(env.PORT ?? 3000),
    db: {
      host: required(env, 'DB_HOST'),
      port: Number(env.DB_PORT ?? 5432),
      user: required(env, 'DB_USER'),
      password: required(env, 'DB_PASSWORD'),
      name: required(env, 'DB_NAME'),
    },
    jwt: {
      issuer: env.JWT_ISSUER ?? 'techstore-auth',
      accessSecret: required(env, 'JWT_SECRET'),
      accessTtl: Number(env.JWT_ACCESS_TTL ?? 900),
      refreshSecret: required(env, 'JWT_REFRESH_SECRET'),
      refreshTtl: Number(env.JWT_REFRESH_TTL ?? 604800),
    },
  };
}
