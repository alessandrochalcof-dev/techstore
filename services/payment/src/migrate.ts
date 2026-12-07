import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { loadDbConfig } from './config';
import { typeOrmOptions } from './database/typeorm-options';

/**
 * Aplica las migraciones pendientes y termina (Job de Kubernetes). Solo necesita las variables
 * de la base de datos; TypeORM registra las aplicadas, así que repetirlo no cambia nada.
 */
async function migrate() {
  const dataSource = new DataSource({ ...typeOrmOptions(loadDbConfig()), migrationsRun: false });
  await dataSource.initialize();
  try {
    const applied = await dataSource.runMigrations({ transaction: 'each' });
    return applied.map((m) => m.name);
  } finally {
    await dataSource.destroy();
  }
}

const log = (level: string, message: string, extra: object = {}) =>
  console.log(JSON.stringify({ level, service: 'payment', message, ...extra }));

migrate().then(
  (applied) => log('info', 'migraciones aplicadas', { applied }),
  (err: unknown) => {
    log('error', 'migraciones fallidas', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exitCode = 1;
  },
);
