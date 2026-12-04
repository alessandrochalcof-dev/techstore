import 'reflect-metadata';
import * as argon2 from 'argon2';
import { loadConfig } from './config';
import dataSource from './database/data-source';
import { Role } from './users/role.enum';
import { User } from './users/user.entity';

/** Crea (o actualiza) el usuario admin a partir de ADMIN_EMAIL / ADMIN_PASSWORD. */
async function seed() {
  loadConfig();
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) throw new Error('Faltan ADMIN_EMAIL y/o ADMIN_PASSWORD');
  await dataSource.initialize();
  await dataSource.runMigrations();
  const repo = dataSource.getRepository(User);
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const existing = await repo.findOne({ where: { email } });
  await repo.save(
    existing
      ? Object.assign(existing, { passwordHash, role: Role.Admin })
      : repo.create({ email, passwordHash, role: Role.Admin }),
  );
  console.log(JSON.stringify({ service: 'auth', message: `Admin listo: ${email}` }));
  await dataSource.destroy();
}

seed().catch((err) => {
  console.error(JSON.stringify({ service: 'auth', level: 'error', message: String(err) }));
  process.exit(1);
});
