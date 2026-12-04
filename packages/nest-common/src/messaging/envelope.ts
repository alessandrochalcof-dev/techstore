import { randomUUID } from 'node:crypto';

/** Sobre común de eventos (ver packages/contracts). */
export interface EventEnvelope<P = unknown> {
  eventId: string;
  type: string;
  version: number;
  occurredAt: string;
  correlationId: string;
  payload: P;
}

export function createEnvelope<P>(
  type: string,
  correlationId: string,
  payload: P,
  version = 1,
): EventEnvelope<P> {
  return {
    eventId: randomUUID(),
    type,
    version,
    occurredAt: new Date().toISOString(),
    correlationId,
    payload,
  };
}
