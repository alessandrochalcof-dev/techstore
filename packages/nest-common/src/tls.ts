import { readFileSync } from 'node:fs';

/** Opciones TLS que aceptan tanto `pg` como TypeORM. */
export interface PostgresSsl {
  ca: string;
  rejectUnauthorized: true;
}

/** Modos admitidos: los mismos nombres que libpq. Solo `verify-full` en el stack. */
export type PostgresSslMode = 'disable' | 'verify-full';

/**
 * TLS hacia PostgreSQL desde DB_SSLMODE y DB_SSLROOTCERT (ruta a la CA en PEM).
 * `verify-full` valida la cadena contra esa CA y que el certificado sea del host
 * (comprobación de nombre de `tls.connect`). `disable` solo se usa en pruebas con
 * Testcontainers. Por defecto `verify-full`.
 */
export function postgresSslFromEnv(env: NodeJS.ProcessEnv): false | PostgresSsl {
  const mode = (env.DB_SSLMODE ?? 'verify-full') as PostgresSslMode;
  if (mode === 'disable') return false;
  if (mode !== 'verify-full') {
    throw new Error(`DB_SSLMODE inválido: ${String(mode)} (usa verify-full o disable)`);
  }
  const caPath = env.DB_SSLROOTCERT;
  if (!caPath) throw new Error('Falta la variable de entorno DB_SSLROOTCERT (CA de PostgreSQL)');
  return { ca: readFileSync(caPath, 'utf8'), rejectUnauthorized: true };
}
