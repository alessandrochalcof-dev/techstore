export interface MessagingOptions {
  url: string;
  exchange: string;
  /** Esperas de cada reintento (ms): define cuántos reintentos hay antes de la DLQ. */
  retryDelaysMs: number[];
  prefetch: number;
  /** Si se indica, se activa el relay del Outbox (requiere TypeOrmModule con las entidades). */
  outbox?: { pollMs: number; batchSize: number };
}

export interface JwtGuardOptions {
  secret: string;
  issuer: string;
}

export const MESSAGING_OPTIONS = Symbol('MESSAGING_OPTIONS');
export const JWT_GUARD_OPTIONS = Symbol('JWT_GUARD_OPTIONS');

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`Falta la variable de entorno ${key}`);
  return value;
}

/** Lee AMQP_URL, RABBITMQ_EXCHANGE, RETRY_DELAYS_MS, AMQP_PREFETCH y (opcional) OUTBOX_*. */
export function messagingOptionsFromEnv(
  env: NodeJS.ProcessEnv,
  withOutbox: boolean,
): MessagingOptions {
  const raw = env.RETRY_DELAYS_MS ?? '1000,5000,25000';
  const retryDelaysMs = raw.split(',').map((s) => Number(s.trim()));
  if (retryDelaysMs.some((n) => !Number.isInteger(n) || n <= 0)) {
    throw new Error(`RETRY_DELAYS_MS inválido: ${raw}`);
  }
  return {
    url: required(env, 'AMQP_URL'),
    exchange: env.RABBITMQ_EXCHANGE ?? 'techstore.events',
    retryDelaysMs,
    prefetch: Number(env.AMQP_PREFETCH ?? 10),
    outbox: withOutbox
      ? {
          pollMs: Number(env.OUTBOX_POLL_MS ?? 500),
          batchSize: Number(env.OUTBOX_BATCH_SIZE ?? 50),
        }
      : undefined,
  };
}

export function jwtGuardOptionsFromEnv(env: NodeJS.ProcessEnv): JwtGuardOptions {
  return { secret: required(env, 'JWT_SECRET'), issuer: env.JWT_ISSUER ?? 'techstore-auth' };
}
