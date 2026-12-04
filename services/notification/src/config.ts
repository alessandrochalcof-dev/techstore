import { KeycloakAuthOptions, keycloakAuthOptionsFromEnv } from '@techstore/auth-nest';
import { MessagingOptions, messagingOptionsFromEnv } from '@techstore/nest-common';

export interface AppConfig {
  port: number;
  auth: KeycloakAuthOptions;
  messaging: MessagingOptions;
  redisUrl: string;
  /** Intervalo del evento `heartbeat` del stream SSE (mantiene viva la conexión en proxies). */
  heartbeatMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (!env.REDIS_URL) throw new Error('Falta la variable de entorno REDIS_URL');
  return {
    port: Number(env.PORT ?? 3000),
    auth: keycloakAuthOptionsFromEnv(env),
    messaging: messagingOptionsFromEnv(env, false),
    redisUrl: env.REDIS_URL,
    heartbeatMs: Number(env.SSE_HEARTBEAT_MS ?? 15000),
  };
}

export const CONFIG = Symbol('APP_CONFIG');
export const REDIS = Symbol('REDIS');
