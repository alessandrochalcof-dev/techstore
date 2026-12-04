import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button, Card } from 'shell/ui';
import { ordersApi, ordersKeys } from '../api';
import { useBasePath } from '../basePath';
import { ErrorState, Loading } from '../components/States';
import { StatusBadge } from '../components/StatusBadge';
import { formatPrice } from '../format';

const date = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'short' });

export function OrdersListPage() {
  const base = useBasePath();
  const orders = useQuery({ queryKey: ordersKeys.all, queryFn: ordersApi.list });

  return (
    <section className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">Mis pedidos</h1>
      {orders.isPending && <Loading what="tus pedidos" />}
      {orders.isError && (
        <ErrorState
          message={`No se pudieron cargar los pedidos: ${orders.error.message}`}
          onRetry={() => void orders.refetch()}
        />
      )}
      {orders.data?.length === 0 && (
        <Card className="text-center" data-testid="orders-empty">
          <p className="text-slate-700">Todavía no tienes pedidos.</p>
          <Link to="/catalog">
            <Button className="mt-4">Ir al catálogo</Button>
          </Link>
        </Card>
      )}
      {orders.data && orders.data.length > 0 && (
        <ul className="space-y-3">
          {orders.data.map((o) => (
            <li key={o.id} data-testid="order-row" data-order-id={o.id}>
              <Link
                to={`${base}/${o.id}`}
                className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-4 shadow-sm transition-shadow hover:shadow-md sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="truncate font-mono text-xs text-slate-500">#{o.id.slice(0, 8)}</p>
                  <p className="truncate text-sm text-slate-900">
                    {o.items.map((i) => `${i.quantity}× ${i.productName}`).join(', ')}
                  </p>
                  <p className="text-xs text-slate-500">{date.format(new Date(o.createdAt))}</p>
                </div>
                <div className="flex items-center gap-4 sm:justify-end">
                  <span className="font-semibold">{formatPrice(o.totalCents)}</span>
                  <StatusBadge status={o.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
