import { readFileSync } from 'node:fs';
import { KeycloakAuthOptions, keycloakAuthOptionsFromEnv } from '@techstore/auth-nest';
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
  auth: KeycloakAuthOptions;
  messaging: MessagingOptions;
  inventoryGrpcUrl: string;
  /** CA (PEM) con la que se valida el certificado TLS de Inventory; `null` = sin TLS (solo pruebas). */
  inventoryGrpcCa: string | null;
  catalogUrl: string;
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
      ssl: postgresSslFromEnv(env),
    },
    auth: keycloakAuthOptionsFromEnv(env),
    messaging: messagingOptionsFromEnv(env, true),
    inventoryGrpcUrl: required(env, 'INVENTORY_GRPC_URL'),
    inventoryGrpcCa: readFileSync(required(env, 'INVENTORY_GRPC_CA'), 'utf8'),
    catalogUrl: required(env, 'CATALOG_URL'),
  };
}

export const CONFIG = Symbol('APP_CONFIG');
