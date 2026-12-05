import { createTokenManager } from '../src/auth/token-manager';
import type { StoredTokens } from '../src/auth/token-store';

const NOW = 1_000_000;
const tokens = (n: number, expiresIn = 300): StoredTokens => ({
  accessToken: `access-${n}`,
  refreshToken: `refresh-${n}`,
  idToken: `id-${n}`,
  expiresAt: NOW + expiresIn,
});

function setup(refresh: (rt: string) => Promise<StoredTokens>) {
  const save = jest.fn(async () => undefined);
  const clear = jest.fn(async () => undefined);
  const onChange = jest.fn();
  const manager = createTokenManager({
    refresh: jest.fn(refresh),
    save,
    clear,
    onChange,
    now: () => NOW,
  });
  return { manager, save, clear, onChange };
}

describe('createTokenManager', () => {
  it('devuelve el access token vigente sin renovar', async () => {
    const { manager } = setup(async () => tokens(2));
    manager.restore(tokens(1));
    await expect(manager.validAccessToken()).resolves.toBe('access-1');
  });

  it('renueva cuando está por caducar y guarda solo en el almacén seguro', async () => {
    const { manager, save } = setup(async () => tokens(2));
    manager.restore(tokens(1, 10));
    await expect(manager.validAccessToken()).resolves.toBe('access-2');
    expect(save).toHaveBeenCalledWith(tokens(2));
  });

  it('una sola renovación aunque la pidan varias peticiones a la vez', async () => {
    let calls = 0;
    const { manager } = setup(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 5));
      return tokens(2);
    });
    manager.restore(tokens(1, 0));
    const results = await Promise.all([manager.validAccessToken(), manager.validAccessToken()]);
    expect(results).toEqual(['access-2', 'access-2']);
    expect(calls).toBe(1);
  });

  it('si Keycloak rechaza el refresh token (invalid_grant) cierra la sesión local', async () => {
    const { manager, clear, onChange } = setup(async () => {
      throw Object.assign(new Error('Session not active'), { code: 'invalid_grant' });
    });
    manager.restore(tokens(1, 0));
    await expect(manager.validAccessToken()).resolves.toBeNull();
    expect(clear).toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('un fallo de red conserva la sesión y propaga el error', async () => {
    const { manager, clear } = setup(async () => {
      throw new TypeError('Network request failed');
    });
    manager.restore(tokens(1, 0));
    await expect(manager.validAccessToken()).rejects.toThrow('Network request failed');
    expect(clear).not.toHaveBeenCalled();
    expect(manager.get()).toEqual(tokens(1, 0));
  });
});
