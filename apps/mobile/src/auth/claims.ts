/** Datos del usuario que la app muestra, sacados del access token de Keycloak. */
export interface SessionUser {
  sub: string;
  username?: string;
  name?: string;
  email?: string;
  roles: string[];
}

/** Decodifica el payload de un JWT (sin validar: la firma la validan Kong y los servicios). */
export function decodeJwtPayload(token: string): Record<string, unknown> {
  const part = token.split('.')[1];
  if (!part) throw new Error('Token JWT mal formado');
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

/** Roles del realm propios de la app (Keycloak añade además default-roles-*, offline_access…). */
const APP_ROLES = new Set(['admin', 'customer']);

export function userFromAccessToken(accessToken: string): SessionUser {
  const c = decodeJwtPayload(accessToken);
  const realmRoles = ((c.realm_access as { roles?: unknown } | undefined)?.roles ?? []) as string[];
  return {
    sub: String(c.sub),
    username: c.preferred_username as string | undefined,
    name: c.name as string | undefined,
    email: c.email as string | undefined,
    roles: realmRoles.filter((r) => APP_ROLES.has(r)).sort(),
  };
}
