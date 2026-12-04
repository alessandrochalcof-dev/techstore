import { z } from 'zod';
import { envelopeSchema, moneySchema, orderItemSchema } from './envelope.js';

export { EXCHANGE, envelopeSchema, moneySchema, orderItemSchema } from './envelope.js';

export const RoutingKeys = {
  OrderCreated: 'order.created',
  StockReserved: 'stock.reserved',
  StockFailed: 'stock.failed',
  PaymentApproved: 'payment.approved',
  PaymentFailed: 'payment.failed',
  OrderConfirmed: 'order.confirmed',
  OrderCancelled: 'order.cancelled',
} as const;
export type RoutingKey = (typeof RoutingKeys)[keyof typeof RoutingKeys];

const orderId = z.string().uuid();

/** Tokens de prueba al estilo de las pasarelas: nunca se manejan números de tarjeta reales. */
export const PaymentTestTokens = {
  Approve: 'tok_visa',
  Declined: 'tok_chargeDeclined',
  InsufficientFunds: 'tok_insufficientFunds',
} as const;
export const paymentTokenSchema = z.string().regex(/^tok_[A-Za-z0-9_]{1,40}$/);
const userId = z.string().uuid();

export const OrderCreatedV1 = envelopeSchema(
  RoutingKeys.OrderCreated,
  1,
  z.object({
    orderId,
    userId,
    items: z.array(orderItemSchema).min(1),
    total: moneySchema,
    /** Token de pago de prueba (campo aditivo y opcional: compatible con v1). */
    paymentToken: paymentTokenSchema.optional(),
  }),
);
export const StockReservedV1 = envelopeSchema(
  RoutingKeys.StockReserved,
  1,
  z.object({ orderId, userId, total: moneySchema }),
);
export const StockFailedV1 = envelopeSchema(
  RoutingKeys.StockFailed,
  1,
  z.object({ orderId, userId, reason: z.string() }),
);
export const PaymentApprovedV1 = envelopeSchema(
  RoutingKeys.PaymentApproved,
  1,
  z.object({ orderId, userId, paymentId: z.string().uuid(), amount: moneySchema }),
);
export const PaymentFailedV1 = envelopeSchema(
  RoutingKeys.PaymentFailed,
  1,
  z.object({ orderId, userId, reason: z.string() }),
);
export const OrderConfirmedV1 = envelopeSchema(
  RoutingKeys.OrderConfirmed,
  1,
  z.object({ orderId, userId }),
);
export const OrderCancelledV1 = envelopeSchema(
  RoutingKeys.OrderCancelled,
  1,
  z.object({ orderId, userId, reason: z.string() }),
);

/** Registro routing key → versión → esquema. */
export const EventSchemas = {
  [RoutingKeys.OrderCreated]: { 1: OrderCreatedV1 },
  [RoutingKeys.StockReserved]: { 1: StockReservedV1 },
  [RoutingKeys.StockFailed]: { 1: StockFailedV1 },
  [RoutingKeys.PaymentApproved]: { 1: PaymentApprovedV1 },
  [RoutingKeys.PaymentFailed]: { 1: PaymentFailedV1 },
  [RoutingKeys.OrderConfirmed]: { 1: OrderConfirmedV1 },
  [RoutingKeys.OrderCancelled]: { 1: OrderCancelledV1 },
} as const;

export type OrderCreated = z.infer<typeof OrderCreatedV1>;
export type StockReserved = z.infer<typeof StockReservedV1>;
export type StockFailed = z.infer<typeof StockFailedV1>;
export type PaymentApproved = z.infer<typeof PaymentApprovedV1>;
export type PaymentFailed = z.infer<typeof PaymentFailedV1>;
export type OrderConfirmed = z.infer<typeof OrderConfirmedV1>;
export type OrderCancelled = z.infer<typeof OrderCancelledV1>;

/** Valida un mensaje entrante según su routing key y su campo `version`. */
export function parseEvent(routingKey: string, data: unknown) {
  const byVersion = EventSchemas[routingKey as RoutingKey] as
    Record<number, z.ZodTypeAny> | undefined;
  if (!byVersion) throw new Error(`Routing key desconocida: ${routingKey}`);
  const version = (data as { version?: unknown } | null)?.version;
  const schema = typeof version === 'number' ? byVersion[version] : undefined;
  if (!schema) throw new Error(`Versión no soportada para ${routingKey}: ${String(version)}`);
  return schema.parse(data);
}
