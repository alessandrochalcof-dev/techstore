import { PermanentError, nextDestination, retryCount } from '../src/messaging/retry';

describe('reintentos con backoff y DLQ', () => {
  const q = 'order.stock-failed';

  it('envía a la cola de reintento N y a la DLQ al agotar los intentos', () => {
    const err = new Error('postgres caído');
    expect(nextDestination(q, 1, 3, err).queue).toBe(`${q}.retry.1`);
    expect(nextDestination(q, 3, 3, err).queue).toBe(`${q}.retry.3`);
    expect(nextDestination(q, 4, 3, err)).toEqual({ queue: `${q}.dlq`, permanent: false });
  });

  it('los errores permanentes van directo a la DLQ', () => {
    expect(nextDestination(q, 1, 3, new PermanentError('json roto'))).toEqual({
      queue: `${q}.dlq`,
      permanent: true,
    });
  });

  it('lee x-retry-count de forma segura', () => {
    expect(retryCount(undefined)).toBe(0);
    expect(retryCount({ 'x-retry-count': 2 })).toBe(2);
    expect(retryCount({ 'x-retry-count': 'basura' })).toBe(0);
  });
});
