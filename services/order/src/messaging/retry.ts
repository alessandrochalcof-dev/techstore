/** Error que no se arregla reintentando (mensaje mal formado): va directo a la DLQ. */
export class PermanentError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PermanentError';
  }
}

export const HEADER_RETRY_COUNT = 'x-retry-count';
export const HEADER_CORRELATION_ID = 'x-correlation-id';
export const HEADER_ORIGINAL_KEY = 'x-original-routing-key';
export const HEADER_LAST_ERROR = 'x-last-error';

export const retryQueue = (queue: string, n: number) => `${queue}.retry.${n}`;
export const dlq = (queue: string) => `${queue}.dlq`;

/** Decide a qué cola va un mensaje que falló en su intento `attempt` (1..). */
export function nextDestination(
  queue: string,
  attempt: number,
  maxRetries: number,
  err: unknown,
): { queue: string; permanent: boolean } {
  if (err instanceof PermanentError) return { queue: dlq(queue), permanent: true };
  if (attempt > maxRetries) return { queue: dlq(queue), permanent: false };
  return { queue: retryQueue(queue, attempt), permanent: false };
}

export function retryCount(headers: Record<string, unknown> | undefined): number {
  const n = Number(headers?.[HEADER_RETRY_COUNT] ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
