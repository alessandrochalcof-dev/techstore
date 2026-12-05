import { decodeJwtPayload, userFromAccessToken } from '../src/auth/claims';

const b64url = (o: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const jwt = (payload: unknown) => `${b64url({ alg: 'RS256' })}.${b64url(payload)}.firma`;

describe('claims', () => {
  it('extrae usuario y solo los roles de la tienda', () => {
    const user = userFromAccessToken(
      jwt({
        sub: 'u-1',
        preferred_username: 'ana',
        name: 'Ana Pérez',
        email: 'ana@techstore.dev',
        realm_access: { roles: ['offline_access', 'customer', 'default-roles-techstore', 'admin'] },
      }),
    );
    expect(user).toEqual({
      sub: 'u-1',
      username: 'ana',
      name: 'Ana Pérez',
      email: 'ana@techstore.dev',
      roles: ['admin', 'customer'],
    });
  });

  it('decodifica UTF-8 y base64url', () => {
    expect(decodeJwtPayload(jwt({ name: 'Ñandú ✓' })).name).toBe('Ñandú ✓');
  });

  it('rechaza un token mal formado', () => {
    expect(() => decodeJwtPayload('no-es-un-jwt')).toThrow('mal formado');
  });
});
