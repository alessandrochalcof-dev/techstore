import * as SecureStore from 'expo-secure-store';

/**
 * Tokens persistidos solo en expo-secure-store (Android Keystore / iOS Keychain), nunca en
 * AsyncStorage. Cada token va en su propia clave: los JWT de Keycloak rondan los 1-2 KB.
 */
export interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  /** Caducidad del access token en segundos epoch. */
  expiresAt: number;
}

const KEYS = {
  accessToken: 'techstore.accessToken',
  refreshToken: 'techstore.refreshToken',
  idToken: 'techstore.idToken',
  expiresAt: 'techstore.expiresAt',
} as const;

// Solo con el dispositivo desbloqueado; no viaja en copias de seguridad a otro dispositivo.
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function saveTokens(t: StoredTokens): Promise<void> {
  await SecureStore.setItemAsync(KEYS.accessToken, t.accessToken, OPTIONS);
  await SecureStore.setItemAsync(KEYS.expiresAt, String(t.expiresAt), OPTIONS);
  if (t.refreshToken) await SecureStore.setItemAsync(KEYS.refreshToken, t.refreshToken, OPTIONS);
  else await SecureStore.deleteItemAsync(KEYS.refreshToken, OPTIONS);
  if (t.idToken) await SecureStore.setItemAsync(KEYS.idToken, t.idToken, OPTIONS);
  else await SecureStore.deleteItemAsync(KEYS.idToken, OPTIONS);
}

export async function loadTokens(): Promise<StoredTokens | null> {
  const accessToken = await SecureStore.getItemAsync(KEYS.accessToken, OPTIONS);
  const expiresAt = Number(await SecureStore.getItemAsync(KEYS.expiresAt, OPTIONS));
  if (!accessToken || !Number.isFinite(expiresAt)) return null;
  return {
    accessToken,
    expiresAt,
    refreshToken: (await SecureStore.getItemAsync(KEYS.refreshToken, OPTIONS)) ?? undefined,
    idToken: (await SecureStore.getItemAsync(KEYS.idToken, OPTIONS)) ?? undefined,
  };
}

export async function clearTokens(): Promise<void> {
  await Promise.all(Object.values(KEYS).map((k) => SecureStore.deleteItemAsync(k, OPTIONS)));
}
