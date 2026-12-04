import { login } from '@techstore/session';
import { Button, Card } from '@techstore/ui';
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';

interface LocationState {
  from?: string;
}

/**
 * El login ocurre en Keycloak (Authorization Code + PKCE): esta página solo redirige.
 * El Shell nunca ve la contraseña.
 */
export function LoginPage() {
  const state = (useLocation().state ?? {}) as LocationState;
  const [error, setError] = useState<string | null>(null);
  const start = () => login(state.from ?? '/catalog').catch((e: Error) => setError(e.message));

  useEffect(() => {
    void start();
    // Solo al entrar en la página.
  }, []);

  return (
    <Card title="Iniciar sesión" className="mx-auto max-w-md">
      <p className="text-sm text-slate-600" data-testid="login-redirect">
        Te llevamos a la página segura de inicio de sesión…
      </p>
      {error && (
        <p className="mt-2 text-sm text-red-600">No se pudo contactar con Keycloak: {error}</p>
      )}
      <Button className="mt-4" onClick={() => void start()}>
        Ir a iniciar sesión
      </Button>
    </Card>
  );
}
