import { Link } from 'react-router-dom';
import { Button, Card } from 'shell/ui';

export function EmptyCart() {
  return (
    <Card className="text-center" data-testid="cart-empty">
      <p className="text-slate-700">Tu carrito está vacío.</p>
      <Link to="/catalog">
        <Button className="mt-4">Ir al catálogo</Button>
      </Link>
    </Card>
  );
}
