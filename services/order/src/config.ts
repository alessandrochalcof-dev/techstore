export interface AppConfig {
  port: number;
  db: { host: string; port: number; user: string; password: string; name: string };
  jwt: { issuer: string; accessSecret: string };
  amqp: { url: string; exchange: string; retryDelaysMs: number[]; prefetch: number };
  outbox: { pollMs: number; batchSize: number };
  inventoryGrpcUrl: string;
  catalogUrl: string;
}

export const CONFIG = Symbol('APP_CONFIG');

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`Falta la variable de entorno ${key}`);
  return value;
}

function delays(raw: string): number[] {
  const out = raw.split(',').map((s) => Number(s.trim()));
  if (out.some((n) => !Number.isInteger(n) || n <= 0)) {
    throw new Error(`RETRY_DELAYS_MS inválido: ${raw}`);
  }
  return out;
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
    jwt: { issuer: env.JWT_ISSUER ?? 'techstore-auth', accessSecret: required(env, 'JWT_SECRET') },
    amqp: {
      url: required(env, 'AMQP_URL'),
      exchange: env.RABBITMQ_EXCHANGE ?? 'techstore.events',
      retryDelaysMs: delays(env.RETRY_DELAYS_MS ?? '1000,5000,25000'),
      prefetch: Number(env.AMQP_PREFETCH ?? 10),
    },
    outbox: {
      pollMs: Number(env.OUTBOX_POLL_MS ?? 500),
      batchSize: Number(env.OUTBOX_BATCH_SIZE ?? 50),
    },
    inventoryGrpcUrl: required(env, 'INVENTORY_GRPC_URL'),
    catalogUrl: required(env, 'CATALOG_URL'),
  };
}
