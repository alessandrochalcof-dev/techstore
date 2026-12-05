import { Platform } from 'react-native';

/**
 * API por defecto en desarrollo, según dónde corre la app:
 * - Android físico por USB: `make mobile-android-reverse` publica el WAF del PC en el puerto 8443
 *   del celular (Android no deja abrir puertos < 1024 sin root).
 * - Simulador de iOS: comparte la red del Mac, así que llega directo al WAF en :443.
 */
export function defaultApiUrl(os: string): string {
  return os === 'ios' ? 'https://localhost/api' : 'https://localhost:8443/api';
}

/**
 * Configuración por entorno. Expo inyecta en el bundle las variables EXPO_PUBLIC_* (ver
 * .env.example); sin ellas se usan los valores de desarrollo. Keycloak (8180) tiene el mismo
 * puerto en ambos casos, así el `iss` de los tokens no cambia.
 */
export const env = {
  /** API a través del WAF → Kong. */
  apiUrl: process.env.EXPO_PUBLIC_API_URL ?? defaultApiUrl(Platform.OS),
  /** Debe coincidir con el `iss` de los tokens (KEYCLOAK_PUBLIC_URL del stack). */
  keycloakIssuer:
    process.env.EXPO_PUBLIC_KEYCLOAK_ISSUER ?? 'https://localhost:8180/realms/techstore',
  keycloakClientId: process.env.EXPO_PUBLIC_KEYCLOAK_CLIENT_ID ?? 'techstore-mobile',
} as const;

/** Esquema registrado en app.json y en el cliente techstore-mobile de Keycloak. */
export const REDIRECT_URI = 'techstore://auth/callback';
export const POST_LOGOUT_REDIRECT_URI = 'techstore://auth/logout';
