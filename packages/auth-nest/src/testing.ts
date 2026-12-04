// Solo para pruebas: un "Keycloak de bolsillo" que firma tokens RS256 con una llave de test y
// publica su JWKS en un servidor HTTP local, igual que .../protocol/openid-connect/certs.
import { SignJWT, exportJWK, generateKeyPair, type KeyLike } from 'jose';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { KeycloakAuthOptions } from './options';

export interface TestTokenOptions {
  roles?: string[];
  email?: string;
  issuer?: string;
  audience?: string;
  expiresInSeconds?: number;
}

export interface TestKeycloak {
  /** Opciones para KeycloakAuthModule.forRoot / las variables KEYCLOAK_*. */
  options: KeycloakAuthOptions;
  /** Access token RS256 como los de Keycloak (realm_access.roles, aud techstore-api). */
  token(sub: string, opts?: TestTokenOptions): Promise<string>;
  close(): Promise<void>;
}

export const TEST_ISSUER = 'http://localhost:8180/realms/techstore';

export async function startTestKeycloak(): Promise<TestKeycloak> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const options: KeycloakAuthOptions = {
    jwksUri: `http://127.0.0.1:${port}/realms/techstore/protocol/openid-connect/certs`,
    issuer: TEST_ISSUER,
    audience: 'techstore-api',
  };
  const sign = (key: KeyLike, sub: string, o: TestTokenOptions) =>
    new SignJWT({
      email: o.email ?? `${sub}@techstore.test`,
      realm_access: { roles: o.roles ?? ['customer'] },
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setSubject(sub)
      .setIssuer(o.issuer ?? options.issuer)
      .setAudience(o.audience ?? options.audience)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + (o.expiresInSeconds ?? 300))
      .sign(key);
  return {
    options,
    token: (sub, o = {}) => sign(privateKey, sub, o),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
