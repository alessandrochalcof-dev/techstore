import { BrowserEvents, on } from '@techstore/session';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

/** Aviso global cuando otro MFE emite order:created. */
export function OrderToast() {
  const [orderId, setOrderId] = useState<string | null>(null);
  useEffect(
    () =>
      on(BrowserEvents.OrderCreated, (d) => {
        setOrderId(d.orderId);
      }),
    [],
  );
  useEffect(() => {
    if (!orderId) return;
    const t = setTimeout(() => setOrderId(null), 6000);
    return () => clearTimeout(t);
  }, [orderId]);
  if (!orderId) return null;
  return (
    <div
      role="status"
      data-testid="order-toast"
      className="fixed bottom-4 right-4 z-50 max-w-xs rounded-lg bg-slate-900 px-4 py-3 text-sm text-white shadow-lg"
    >
      Pedido creado.{' '}
      <Link to={`/orders/${orderId}`} className="font-semibold underline">
        Ver estado
      </Link>
    </div>
  );
}
