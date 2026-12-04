/** Única URL de backend del frontend: el API Gateway (Kong). */
export const API_URL: string = __API_URL__;
/** Realm de Keycloak (OIDC): debe coincidir con el `iss` de los tokens. */
export const KEYCLOAK_REALM_URL: string = __KEYCLOAK_REALM_URL__;
/** Cliente público del navegador (Authorization Code + PKCE). */
export const KEYCLOAK_CLIENT_ID = 'techstore-web';
