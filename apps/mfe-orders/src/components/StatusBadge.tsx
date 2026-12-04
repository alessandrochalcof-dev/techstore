import { statusLabel, type OrderStatus } from '../orders';

const colors: Record<OrderStatus, string> = {
  PENDING: 'bg-amber-100 text-amber-800',
  CONFIRMED: 'bg-green-100 text-green-800',
  CANCELLED: 'bg-red-100 text-red-800',
};

export function StatusBadge({ status }: { status: OrderStatus }) {
  return (
    <span
      data-testid="order-status"
      data-status={status}
      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold ${colors[status]}`}
    >
      {status === 'PENDING' && (
        <span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" aria-hidden />
      )}
      {statusLabel[status]}
    </span>
  );
}
