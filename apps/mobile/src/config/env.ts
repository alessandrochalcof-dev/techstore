/**
 * Configuración por entorno. Expo inyecta en el bundle las variables EXPO_PUBLIC_* (ver
 * .env.example). Los valores por defecto son los de desarrollo con un celular Android por USB:
 * `make mobile-android-reverse` publica en el celular el WAF (8443) y Keycloak (8180) del PC.
 */
export const env = {
  /** API a través del WAF → Kong. */
  apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'https://localhost:8443/api',
  /** Debe coincidir con el `iss` de los tokens (KEYCLOAK_PUBLIC_URL del stack). */
  keycloakIssuer:
    process.env.EXPO_PUBLIC_KEYCLOAK_ISSUER ?? 'https://localhost:8180/realms/techstore',
  keycloakClientId: process.env.EXPO_PUBLIC_KEYCLOAK_CLIENT_ID ?? 'techstore-mobile',
} as const;

/** Esquema registrado en app.json y en el cliente techstore-mobile de Keycloak. */
export const REDIRECT_URI = 'techstore://auth/callback';
export const POST_LOGOUT_REDIRECT_URI = 'techstore://auth/logout';
