import 'reflect-metadata';
import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SignJWT, exportJWK, generateKeyPair, type KeyLike } from 'jose';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtAuthGuard, KeycloakAuthOptions, QUERY_TOKEN_KEY, ROLES_KEY, RolesGuard } from '../src';

const ISSUER = 'http://localhost:8180/realms/techstore';
const AUDIENCE = 'techstore-api';

let server: Server;
let options: KeycloakAuthOptions;
let realmKey: KeyLike;
let otherKey: KeyLike;

/** Emite un token como lo haría Keycloak; `overrides` permite romper cada claim. */
async function token(
  overrides: { iss?: string; aud?: string; exp?: number; roles?: string[]; key?: KeyLike } = {},
) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: 'ana@techstore.dev',
    realm_access: { roles: overrides.roles ?? ['customer'] },
  })
    .setProtectedHeader({ alg: 'RS256', kid: overrides.key === otherKey ? 'otra' : 'realm-key' })
    .setSubject('user-1')
    .setIssuer(overrides.iss ?? ISSUER)
    .setAudience(overrides.aud ?? AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(overrides.exp ?? now + 300)
    .sign(overrides.key ?? realmKey);
}

function context(
  req: Record<string, unknown>,
  meta: Record<string, unknown> = {},
): ExecutionContext {
  const handler = () => undefined;
  for (const [k, v] of Object.entries(meta)) Reflect.defineMetadata(k, v, handler);
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => handler,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

const bearer = (t: string) => ({ headers: { authorization: `Bearer ${t}` }, query: {} });

beforeAll(async () => {
  const realm = await generateKeyPair('RS256');
  realmKey = realm.privateKey;
  const publicKey = realm.publicKey;
  ({ privateKey: otherKey } = await generateKeyPair('RS256'));
  const jwk = { ...(await exportJWK(publicKey)), kid: 'realm-key', alg: 'RS256', use: 'sig' };
  server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  options = { jwksUri: `http://127.0.0.1:${port}/certs`, issuer: ISSUER, audience: AUDIENCE };
});

afterAll(() => new Promise((r) => server.close(r)));

describe('JwtAuthGuard (Keycloak, RS256 + JWKS)', () => {
  const guard = () => new JwtAuthGuard(options, new Reflector());

  it('acepta un token válido y expone sub, email y roles del realm', async () => {
    const req: Record<string, unknown> = bearer(await token({ roles: ['customer', 'admin'] }));
    await expect(guard().canActivate(context(req))).resolves.toBe(true);
    expect(req.user).toMatchObject({
      sub: 'user-1',
      email: 'ana@techstore.dev',
      roles: ['customer', 'admin'],
    });
  });

  it.each([
    ['sin token', async () => ({ headers: {}, query: {} })],
    ['issuer distinto', async () => bearer(await token({ iss: 'http://evil/realms/techstore' }))],
    ['audiencia distinta', async () => bearer(await token({ aud: 'account' }))],
    ['expirado', async () => bearer(await token({ exp: Math.floor(Date.now() / 1000) - 120 }))],
    ['firmado con otra clave', async () => bearer(await token({ key: otherKey }))],
    [
      'payload manipulado',
      async () => {
        const [h, , s] = (await token()).split('.');
        const p = Buffer.from(
          JSON.stringify({
            sub: 'user-1',
            iss: ISSUER,
            aud: AUDIENCE,
            exp: 9e9,
            realm_access: { roles: ['admin'] },
          }),
        ).toString('base64url');
        return bearer(`${h}.${p}.${s}`);
      },
    ],
    [
      'HS256 (confusión de algoritmo)',
      async () => {
        const { SignJWT: S } = await import('jose');
        const t = await new S({})
          .setProtectedHeader({ alg: 'HS256' })
          .setSubject('x')
          .setIssuer(ISSUER)
          .setAudience(AUDIENCE)
          .setExpirationTime('5m')
          .sign(new TextEncoder().encode('secreto-compartido'));
        return bearer(t);
      },
    ],
  ])('rechaza con 401: %s', async (_name, build) => {
    await expect(guard().canActivate(context(await build()))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('el token por query solo se acepta en rutas con @AllowQueryToken (SSE)', async () => {
    const t = await token();
    const req = { headers: {}, query: { access_token: t } };
    await expect(guard().canActivate(context(req))).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(guard().canActivate(context(req, { [QUERY_TOKEN_KEY]: true }))).resolves.toBe(
      true,
    );
  });
});

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());
  const withRoles = (roles: string[]) => ({ user: { sub: 'u', roles, claims: {} } });

  it('sin @Roles deja pasar', () => {
    expect(guard.canActivate(context(withRoles([])))).toBe(true);
  });

  it('exige alguno de los roles del realm', () => {
    const meta = { [ROLES_KEY]: ['admin'] };
    expect(guard.canActivate(context(withRoles(['customer', 'admin']), meta))).toBe(true);
    expect(() => guard.canActivate(context(withRoles(['customer']), meta))).toThrow(
      ForbiddenException,
    );
  });
});
