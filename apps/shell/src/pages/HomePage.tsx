import { Button, Card } from '@techstore/ui';
import { Link } from 'react-router-dom';
import { useSession } from '@techstore/session';

export function HomePage() {
  const user = useSession((s) => s.user);
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold text-slate-900">Bienvenido a TechStore</h1>
      <Card>
        <p className="text-slate-700">
          {user
            ? `Hola, ${user.email}. Explora el catálogo de productos.`
            : 'Inicia sesión o regístrate para comprar. El catálogo es público.'}
        </p>
        <Link to="/catalog">
          <Button className="mt-4">Ver catálogo</Button>
        </Link>
      </Card>
    </div>
  );
}
