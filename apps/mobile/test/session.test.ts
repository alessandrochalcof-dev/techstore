import { fakeJwt, nowSeconds } from './helpers';

const mockLogin = jest.fn();
const mockRefresh = jest.fn();
const mockLogout = jest.fn(async (token: unknown) => void token);
jest.mock('../src/auth/keycloak', () => ({
  loginWithKeycloak: () => mockLogin(),
  refreshWithKeycloak: (t: unknown) => mockRefresh(t),
  logoutFromKeycloak: (t: unknown) => mockLogout(t),
}));

let mockStored: unknown = null;
jest.mock('../src/auth/token-store', () => ({
  saveTokens: jest.fn(async (t: unknown) => {
    mockStored = t;
  }),
  loadTokens: jest.fn(async () => mockStored),
  clearTokens: jest.fn(async () => {
    mockStored = null;
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const session = require('../src/auth/session') as typeof import('../src/auth/session');

const accessToken = fakeJwt({
  sub: 'u1',
  name: 'Ana Pérez',
  email: 'ana@techstore.dev',
  realm_access: { roles: ['offline_access', 'customer', 'default-roles-techstore'] },
});
const tokens = (expiresIn = 300) => ({
  accessToken,
  refreshToken: 'refresh',
  idToken: 'id',
  expiresAt: nowSeconds() + expiresIn,
});

describe('store de sesión (login con Keycloak)', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await session.logout();
    mockStored = null;
    session.useSession.setState({ status: 'loading', user: null, error: null });
  });

  it('login: guarda los tokens y expone el usuario con sus roles de la tienda', async () => {
    mockLogin.mockResolvedValueOnce(tokens());
    await session.login();
    const s = session.useSession.getState();
    expect(s.status).toBe('signedIn');
    expect(s.user).toMatchObject({
      name: 'Ana Pérez',
      email: 'ana@techstore.dev',
      roles: ['customer'],
    });
    expect(mockStored).toMatchObject({ refreshToken: 'refresh' });
  });

  it('login cancelado no cambia la sesión; un error se muestra', async () => {
    mockLogin.mockResolvedValueOnce(null);
    await session.login();
    expect(session.useSession.getState().status).toBe('loading');
    mockLogin.mockRejectedValueOnce(new Error('red caída'));
    await session.login();
    expect(session.useSession.getState().error).toBe('red caída');
  });

  it('logout: borra los tokens y cierra la sesión también en Keycloak', async () => {
    mockLogin.mockResolvedValueOnce(tokens());
    await session.login();
    await session.logout();
    expect(session.useSession.getState().status).toBe('signedOut');
    expect(mockStored).toBeNull();
    expect(mockLogout).toHaveBeenCalledWith(expect.objectContaining({ idToken: 'id' }));
  });

  it('al abrir la app renueva un token caducado en silencio', async () => {
    mockStored = tokens(-10);
    mockRefresh.mockResolvedValueOnce({ ...tokens(), accessToken });
    await session.restoreSession();
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(session.useSession.getState().status).toBe('signedIn');
  });

  it('si el refresh token ya no vale (invalid_grant) cierra la sesión', async () => {
    mockStored = tokens(-10);
    mockRefresh.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'invalid_grant' }));
    await session.restoreSession();
    expect(session.useSession.getState().status).toBe('signedOut');
    expect(mockStored).toBeNull();
  });

  it('sin red conserva la sesión guardada', async () => {
    mockStored = tokens(-10);
    mockRefresh.mockRejectedValueOnce(new TypeError('Network request failed'));
    await session.restoreSession();
    expect(session.useSession.getState().status).toBe('signedIn');
  });
});
