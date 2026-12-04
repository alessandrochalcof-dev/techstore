/**
 * Acciones de autenticación que implementa el Shell (OIDC con Keycloak) y pueden invocar los
 * remotes sin conocer el proveedor. React nunca ve la contraseña: el login ocurre en Keycloak.
 */
export interface AuthActions {
  /** Redirige al login de Keycloak (Authorization Code + PKCE) y vuelve a `returnTo`. */
  login: (returnTo?: string) => Promise<void>;
  /** Redirige al registro de Keycloak. */
  register: (returnTo?: string) => Promise<void>;
  /** Cierra la sesión en Keycloak y en el Shell. */
  logout: () => Promise<void>;
  /** Renueva el access token en silencio. Devuelve false si la sesión ya no es válida. */
  renew: () => Promise<boolean>;
}

let actions: AuthActions | null = null;

export function configureAuth(a: AuthActions): void {
  actions = a;
}

function current(): AuthActions {
  if (!actions) throw new Error('Auth no configurada: el Shell debe llamar a configureAuth()');
  return actions;
}

export const login = (returnTo?: string) => current().login(returnTo);
export const register = (returnTo?: string) => current().register(returnTo);
export const logout = () => current().logout();
export const renewSession = () => (actions ? actions.renew() : Promise.resolve(false));
