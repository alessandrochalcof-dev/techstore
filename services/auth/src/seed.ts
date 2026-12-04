import 'reflect-metadata';
import * as argon2 from 'argon2';
import { Repository } from 'typeorm';
import { loadConfig } from './config';
import dataSource from './database/data-source';
import { Role } from './users/role.enum';
import { User } from './users/user.entity';

interface SeedUser {
  email: string;
  password: string;
  role: Role;
}

function fromEnv(prefix: 'ADMIN' | 'CUSTOMER', role: Role): SeedUser {
  const email = process.env[`${prefix}_EMAIL`]?.trim().toLowerCase();
  const password = process.env[`${prefix}_PASSWORD`];
  if (!email || !password) throw new Error(`Faltan ${prefix}_EMAIL y/o ${prefix}_PASSWORD`);
  return { email, password, role };
}

/** Crea o actualiza el usuario (idempotente por email). */
async function upsert(repo: Repository<User>, u: SeedUser): Promise<void> {
  const passwordHash = await argon2.hash(u.password, { type: argon2.argon2id });
  const existing = await repo.findOne({ where: { email: u.email } });
  await repo.save(
    existing
      ? Object.assign(existing, { passwordHash, role: u.role })
      : repo.create({ email: u.email, passwordHash, role: u.role }),
  );
  console.log(JSON.stringify({ service: 'auth', message: `Usuario ${u.role} listo: ${u.email}` }));
}

/** Crea el admin y el cliente de ejemplo a partir de ADMIN_* y CUSTOMER_*. */
async function seed() {
  loadConfig();
  const users = [fromEnv('ADMIN', Role.Admin), fromEnv('CUSTOMER', Role.Customer)];
  await dataSource.initialize();
  await dataSource.runMigrations();
  const repo = dataSource.getRepository(User);
  for (const u of users) await upsert(repo, u);
  await dataSource.destroy();
}

seed().catch((err) => {
  console.error(JSON.stringify({ service: 'auth', level: 'error', message: String(err) }));
  process.exit(1);
});
