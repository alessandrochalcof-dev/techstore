import { Link } from 'react-router-dom';
import { Button } from 'shell/ui';
import { useBasePath } from '../basePath';
import { MAX_QUANTITY } from '../cart';
import { EmptyCart } from '../components/EmptyCart';
import { OrderSummary } from '../components/OrderSummary';
import { formatPrice } from '../format';
import { cartStore, useCart } from '../store';

export function CartPage() {
  const items = useCart();
  const base = useBasePath();

  return (
    <section className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">Carrito</h1>
      {items.length === 0 ? (
        <EmptyCart />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
            {items.map((item) => (
              <li
                key={item.productId}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center"
                data-testid="cart-item"
              >
                <img
                  src={item.imageUrl}
                  alt={item.name}
                  className="h-20 w-20 shrink-0 rounded-md bg-slate-100 object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-900">{item.name}</p>
                  <p className="text-sm text-slate-600">{formatPrice(item.priceCents)} c/u</p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    aria-label={`Quitar una unidad de ${item.name}`}
                    onClick={() => cartStore.setQuantity(item.productId, item.quantity - 1)}
                  >
                    −
                  </Button>
                  <span className="w-8 text-center" data-testid="cart-item-qty">
                    {item.quantity}
                  </span>
                  <Button
                    variant="secondary"
                    aria-label={`Añadir una unidad de ${item.name}`}
                    disabled={item.quantity >= MAX_QUANTITY}
                    onClick={() => cartStore.setQuantity(item.productId, item.quantity + 1)}
                  >
                    +
                  </Button>
                </div>
                <p className="w-28 font-semibold sm:text-right">
                  {formatPrice(item.priceCents * item.quantity)}
                </p>
                <Button variant="ghost" onClick={() => cartStore.setQuantity(item.productId, 0)}>
                  Quitar
                </Button>
              </li>
            ))}
          </ul>
          <OrderSummary items={items}>
            <div className="space-y-2">
              <Link to={`${base}/checkout`} className="block">
                <Button className="w-full">Ir a pagar</Button>
              </Link>
              <Button variant="ghost" className="w-full" onClick={() => cartStore.clear('user')}>
                Vaciar carrito
              </Button>
            </div>
          </OrderSummary>
        </div>
      )}
    </section>
  );
}
