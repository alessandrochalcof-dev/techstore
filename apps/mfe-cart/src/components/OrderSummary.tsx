import type { ReactNode } from 'react';
import { Card } from 'shell/ui';
import { summarize, type CartItem } from '../cart';
import { formatPrice } from '../format';

export function OrderSummary({ items, children }: { items: CartItem[]; children?: ReactNode }) {
  const { count, totalCents } = summarize(items);
  return (
    <Card title="Resumen">
      <dl className="space-y-2 text-sm">
        <div className="flex justify-between">
          <dt className="text-slate-600">Productos</dt>
          <dd>{count}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-slate-600">Envío</dt>
          <dd>Gratis</dd>
        </div>
        <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-bold">
          <dt>Total</dt>
          <dd data-testid="cart-total">{formatPrice(totalCents)}</dd>
        </div>
      </dl>
      {children && <div className="mt-4">{children}</div>}
    </Card>
  );
}
