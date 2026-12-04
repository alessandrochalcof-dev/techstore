import type { JWTVerifyGetKey } from 'jose';

/** Configuración de la validación de tokens de Keycloak. */
export interface KeycloakAuthOptions {
  /** URL de la JWKS del realm (red interna), p. ej. http://keycloak:8080/realms/techstore/protocol/openid-connect/certs */
  jwksUri: string;
  /** Valor exacto del claim `iss` (URL pública del realm). */
  issuer: string;
  /** Audiencia que debe contener el claim `aud` (techstore-api). */
  audience: string;
  /** Tolerancia de reloj en segundos para `exp`/`nbf` (por defecto 30). */
  clockToleranceSeconds?: number;
  /** Solo pruebas: resolución de claves alternativa a la JWKS remota. */
  keyResolver?: JWTVerifyGetKey;
}

export const KEYCLOAK_AUTH_OPTIONS = Symbol('KEYCLOAK_AUTH_OPTIONS');

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Falta la variable de entorno ${name}`);
  return value;
}

/** Lee KEYCLOAK_JWKS_URL, KEYCLOAK_ISSUER y KEYCLOAK_AUDIENCE (por defecto techstore-api). */
export function keycloakAuthOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): KeycloakAuthOptions {
  return {
    jwksUri: required(env, 'KEYCLOAK_JWKS_URL'),
    issuer: required(env, 'KEYCLOAK_ISSUER'),
    audience: env.KEYCLOAK_AUDIENCE ?? 'techstore-api',
  };
}
