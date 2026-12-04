import {
  MessagingOptions,
  messagingOptionsFromEnv,
  PostgresSsl,
  postgresSslFromEnv,
} from '@techstore/nest-common';

export interface AppConfig {
  port: number;
  db: {
    host: string;
    port: number;
    user: string;
    password: string;
    name: string;
    ssl?: false | PostgresSsl;
  };
  messaging: MessagingOptions;
  /** Importe máximo (céntimos) que aprueba la pasarela simulada. */
  maxAmountCents: number;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`Falta la variable de entorno ${key}`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const maxAmountCents = Number(env.PAYMENT_MAX_AMOUNT_CENTS ?? 500000);
  if (!Number.isInteger(maxAmountCents) || maxAmountCents <= 0) {
    throw new Error('PAYMENT_MAX_AMOUNT_CENTS inválido');
  }
  return {
    port: Number(env.PORT ?? 3000),
    db: {
      host: required(env, 'DB_HOST'),
      port: Number(env.DB_PORT ?? 5432),
      user: required(env, 'DB_USER'),
      password: required(env, 'DB_PASSWORD'),
      name: required(env, 'DB_NAME'),
      ssl: postgresSslFromEnv(env),
    },
    messaging: messagingOptionsFromEnv(env, true),
    maxAmountCents,
  };
}

export const CONFIG = Symbol('APP_CONFIG');
