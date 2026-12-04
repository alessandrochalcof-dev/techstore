import { register } from '@techstore/session';
import { Button, Card } from '@techstore/ui';
import { useEffect, useState } from 'react';

/** El registro también ocurre en Keycloak (prompt=create); al terminar vuelve con sesión. */
export function RegisterPage() {
  const [error, setError] = useState<string | null>(null);
  const start = () => register('/catalog').catch((e: Error) => setError(e.message));

  useEffect(() => {
    void start();
  }, []);

  return (
    <Card title="Crear cuenta" className="mx-auto max-w-md">
      <p className="text-sm text-slate-600">Te llevamos al registro seguro de TechStore…</p>
      {error && (
        <p className="mt-2 text-sm text-red-600">No se pudo contactar con Keycloak: {error}</p>
      )}
      <Button className="mt-4" onClick={() => void start()}>
        Ir al registro
      </Button>
    </Card>
  );
}
