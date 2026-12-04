import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { Repository } from 'typeorm';
import { AuthService } from '../src/auth/auth.service';
import { AppConfig } from '../src/config';
import { Role } from '../src/users/role.enum';
import { User } from '../src/users/user.entity';

const config: AppConfig = {
  port: 0,
  db: { host: '', port: 0, user: '', password: '', name: '' },
  jwt: {
    issuer: 'techstore-auth',
    accessSecret: 'access-secret',
    accessTtl: 900,
    refreshSecret: 'refresh-secret',
    refreshTtl: 3600,
  },
};

/** Repositorio en memoria con lo mínimo que usa AuthService. */
function memoryRepo() {
  const rows: User[] = [];
  const match = (where: Partial<User>) =>
    rows.find((u) => Object.entries(where).every(([k, v]) => u[k as keyof User] === v)) ?? null;
  const repo = {
    rows,
    findOne: jest.fn(async ({ where }: { where: Partial<User> }) => match(where)),
    find: jest.fn(async () => [...rows]),
    create: jest.fn((data: Partial<User>) => Object.assign(new User(), data)),
    save: jest.fn(async (u: User) => {
      if (!u.id) {
        u.id = crypto.randomUUID();
        u.role ??= Role.Customer;
        u.createdAt = new Date();
        rows.push(u);
      }
      return u;
    }),
  };
  return repo;
}

describe('AuthService', () => {
  let repo: ReturnType<typeof memoryRepo>;
  let jwt: JwtService;
  let service: AuthService;

  beforeEach(() => {
    repo = memoryRepo();
    jwt = new JwtService({});
    service = new AuthService(repo as unknown as Repository<User>, jwt, config);
  });

  it('registra un customer con la contraseña hasheada en argon2id', async () => {
    const user = await service.register({ email: 'ana@test.dev', password: 'Secreta123!' });
    expect(user).toMatchObject({ email: 'ana@test.dev', role: Role.Customer });
    expect(user).not.toHaveProperty('passwordHash');
    const stored = repo.rows[0];
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await argon2.verify(stored.passwordHash, 'Secreta123!')).toBe(true);
  });

  it('rechaza un email duplicado', async () => {
    await service.register({ email: 'ana@test.dev', password: 'Secreta123!' });
    await expect(
      service.register({ email: 'ana@test.dev', password: 'OtraClave123' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('login emite tokens con sub, role e issuer', async () => {
    await service.register({ email: 'ana@test.dev', password: 'Secreta123!' });
    const tokens = await service.login({ email: 'ana@test.dev', password: 'Secreta123!' });
    const payload = await jwt.verifyAsync(tokens.accessToken, { secret: 'access-secret' });
    expect(payload).toMatchObject({ role: 'customer', iss: 'techstore-auth' });
    expect(payload.sub).toBe(repo.rows[0].id);
    expect(tokens).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
  });

  it('login con contraseña o email incorrectos devuelve 401', async () => {
    await service.register({ email: 'ana@test.dev', password: 'Secreta123!' });
    await expect(
      service.login({ email: 'ana@test.dev', password: 'mala-clave' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      service.login({ email: 'nadie@test.dev', password: 'Secreta123!' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refresh rota el token: el anterior deja de servir', async () => {
    await service.register({ email: 'ana@test.dev', password: 'Secreta123!' });
    const first = await service.login({ email: 'ana@test.dev', password: 'Secreta123!' });
    const second = await service.refresh(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    await expect(service.refresh(first.refreshToken)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.refresh(second.refreshToken)).resolves.toHaveProperty('accessToken');
  });

  it('refresh rechaza un access token usado como refresh', async () => {
    await service.register({ email: 'ana@test.dev', password: 'Secreta123!' });
    const tokens = await service.login({ email: 'ana@test.dev', password: 'Secreta123!' });
    await expect(service.refresh(tokens.accessToken)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('me devuelve el perfil sin datos sensibles', async () => {
    const created = await service.register({ email: 'ana@test.dev', password: 'Secreta123!' });
    await expect(service.me(created.id)).resolves.toEqual(created);
    await expect(service.me(crypto.randomUUID())).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
