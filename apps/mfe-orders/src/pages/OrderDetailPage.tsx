import { ApiError } from '@techstore/session';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Card } from 'shell/ui';
import { ordersApi, ordersKeys } from '../api';
import { useBasePath } from '../basePath';
import { ErrorState, Loading } from '../components/States';
import { StatusBadge } from '../components/StatusBadge';
import { formatPrice } from '../format';
import { humanizeReason } from '../orders';

const statusHelp = {
  PENDING: 'Estamos reservando el stock y procesando el pago…',
  CONFIRMED: 'Pago aprobado y stock reservado. ¡Gracias por tu compra!',
  CANCELLED: 'El pedido se canceló. Si había stock reservado, ya se liberó.',
} as const;

export function OrderDetailPage() {
  const { id = '' } = useParams();
  const base = useBasePath();
  const order = useQuery({
    queryKey: ordersKeys.detail(id),
    queryFn: () => ordersApi.get(id),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });

  return (
    <section className="space-y-4">
      <Link to={base} className="text-sm text-indigo-600 hover:underline">
        ← Mis pedidos
      </Link>
      {order.isPending && <Loading what="el pedido" />}
      {order.isError &&
        (order.error instanceof ApiError && order.error.status === 404 ? (
          <Card>
            <p className="text-slate-700">Este pedido no existe o no es tuyo.</p>
          </Card>
        ) : (
          <ErrorState
            message={`No se pudo cargar el pedido: ${order.error.message}`}
            onRetry={() => void order.refetch()}
          />
        ))}
      {order.data && (
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <Card
            title={
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Pedido <span className="font-mono text-sm">#{order.data.id.slice(0, 8)}</span>
                </span>
                <StatusBadge status={order.data.status} />
              </div>
            }
          >
            <p className="text-sm text-slate-600" data-testid="status-help">
              {statusHelp[order.data.status]}
            </p>
            {order.data.status === 'CANCELLED' && order.data.cancelReason && (
              <p
                role="alert"
                data-testid="cancel-reason"
                className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-700"
              >
                Motivo: {humanizeReason(order.data.cancelReason, order.data.items)}
              </p>
            )}
            <ul className="mt-4 divide-y divide-slate-200">
              {order.data.items.map((i) => (
                <li key={i.productId} className="flex justify-between gap-4 py-2 text-sm">
                  <span>
                    {i.quantity}× {i.productName}
                  </span>
                  <span className="font-medium">{formatPrice(i.quantity * i.unitPriceCents)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 flex justify-between border-t border-slate-200 pt-2 font-bold">
              <span>Total</span>
              <span>{formatPrice(order.data.totalCents)}</span>
            </p>
          </Card>
          <Card title="Entrega">
            {order.data.shippingAddress ? (
              <address className="space-y-1 text-sm not-italic text-slate-700">
                <p className="font-medium">{order.data.shippingAddress.fullName}</p>
                <p>{order.data.shippingAddress.line1}</p>
                <p>{order.data.shippingAddress.city}</p>
                <p>{order.data.shippingAddress.phone}</p>
              </address>
            ) : (
              <p className="text-sm text-slate-500">Sin dirección registrada.</p>
            )}
          </Card>
        </div>
      )}
    </section>
  );
}
