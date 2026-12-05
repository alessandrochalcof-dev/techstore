import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { CLIENT_PLATFORMS, ClientPlatform, metricsRegistry } from '@techstore/nest-common';
import { Counter, Gauge, Histogram } from 'prom-client';
import { DataSource } from 'typeorm';
import { OrderStatus } from './order.entity';

/** Pedidos en PENDING más allá de este tiempo se consideran atascados (alerta OrdersStuckPending). */
export const STUCK_PENDING_SECONDS = 300;

export const ordersCreated = new Counter({
  name: 'techstore_orders_created_total',
  help: 'Pedidos creados (PENDING) por plataforma del cliente',
  labelNames: ['client_platform'] as const,
  registers: [metricsRegistry],
});

/** Embudo de la saga: cada transición de estado con el evento que la causó. */
export const orderStatusChanges = new Counter({
  name: 'techstore_order_status_changes_total',
  help: 'Transiciones de estado de pedidos (status: PENDING | CONFIRMED | CANCELLED)',
  labelNames: ['status', 'cause'] as const,
  registers: [metricsRegistry],
});

// Series en 0 desde el arranque: un contador sin observaciones no existe y los paneles y las
// alertas no lo verían (p. ej., "cancelados" antes de la primera cancelación).
for (const client_platform of CLIENT_PLATFORMS) ordersCreated.inc({ client_platform }, 0);
for (const [status, cause] of [
  [OrderStatus.Pending, 'order.created'],
  [OrderStatus.Confirmed, 'payment.approved'],
  [OrderStatus.Cancelled, 'stock.failed'],
  [OrderStatus.Cancelled, 'payment.failed'],
]) {
  orderStatusChanges.inc({ status, cause }, 0);
}

export const orderConfirmationSeconds = new Histogram({
  name: 'techstore_order_confirmation_seconds',
  help: 'Segundos desde que el pedido se crea (PENDING) hasta que pasa a CONFIRMED',
  buckets: [0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300],
  registers: [metricsRegistry],
});

// Las series por estado se leen de orders_db en cada scrape: son el estado real aunque haya
// varias réplicas (todas devuelven lo mismo; las reglas usan max()).
let source: DataSource | null = null;

new Gauge({
  name: 'techstore_orders',
  help: 'Pedidos por estado (consulta a orders_db en cada scrape)',
  labelNames: ['status'] as const,
  registers: [metricsRegistry],
  async collect() {
    if (!source) return;
    const rows: { status: OrderStatus; n: number }[] = await source
      .query('SELECT status, count(*)::int AS n FROM orders GROUP BY status')
      .catch(() => []);
    for (const status of Object.values(OrderStatus)) {
      this.set({ status }, rows.find((r) => r.status === status)?.n ?? 0);
    }
  },
});

new Gauge({
  name: 'techstore_orders_pending_stuck',
  help: `Pedidos en PENDING desde hace más de ${STUCK_PENDING_SECONDS} s`,
  registers: [metricsRegistry],
  async collect() {
    if (!source) return;
    const rows: { n: number }[] = await source
      .query(
        `SELECT count(*)::int AS n FROM orders
         WHERE status = 'PENDING' AND created_at < now() - make_interval(secs => $1)`,
        [STUCK_PENDING_SECONDS],
      )
      .catch(() => []);
    this.set(rows[0]?.n ?? 0);
  },
});

new Gauge({
  name: 'techstore_orders_pending_oldest_age_seconds',
  help: 'Antigüedad en segundos del pedido PENDING más antiguo (0 si no hay)',
  registers: [metricsRegistry],
  async collect() {
    if (!source) return;
    const rows: { age: number }[] = await source
      .query(
        `SELECT COALESCE(EXTRACT(EPOCH FROM now() - min(created_at)), 0)::float AS age
         FROM orders WHERE status = 'PENDING'`,
      )
      .catch(() => []);
    this.set(rows[0]?.age ?? 0);
  },
});

/** Conecta los gauges a la base del servicio mientras el módulo está vivo. */
@Injectable()
export class OrdersMetricsSource implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly dataSource: DataSource) {}

  onModuleInit() {
    source = this.dataSource;
  }

  onModuleDestroy() {
    if (source === this.dataSource) source = null;
  }
}

export function recordOrderCreated(platform: ClientPlatform): void {
  ordersCreated.inc({ client_platform: platform });
  orderStatusChanges.inc({ status: OrderStatus.Pending, cause: 'order.created' });
}

export function recordOrderConfirmed(createdAt: Date): void {
  orderStatusChanges.inc({ status: OrderStatus.Confirmed, cause: 'payment.approved' });
  orderConfirmationSeconds.observe(Math.max(0, (Date.now() - createdAt.getTime()) / 1000));
}

export function recordOrderCancelled(cause: string): void {
  orderStatusChanges.inc({ status: OrderStatus.Cancelled, cause });
}
