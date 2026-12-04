import { z } from 'zod';

export const EXCHANGE = 'techstore.events';

/** Sobre común a todos los eventos. `eventId` permite consumers idempotentes. */
export const envelopeSchema = <T extends string, V extends number, P extends z.ZodTypeAny>(
  type: T,
  version: V,
  payload: P,
) =>
  z.object({
    eventId: z.string().uuid(),
    type: z.literal(type),
    version: z.literal(version),
    occurredAt: z.string().datetime(),
    correlationId: z.string().min(1),
    payload,
  });

export const moneySchema = z.number().int().nonnegative(); // céntimos
export const orderItemSchema = z.object({
  productId: z.string().uuid(),
  quantity: z.number().int().positive(),
  unitPrice: moneySchema,
});
