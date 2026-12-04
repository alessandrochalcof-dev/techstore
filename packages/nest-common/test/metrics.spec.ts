import { EventEmitter } from 'node:events';
import type { NextFunction, Request, Response } from 'express';
import {
  httpMetricsMiddleware,
  httpRequestDuration,
  metricsRegistry,
} from '../src/observability/metrics';

function call(originalUrl: string, routePath: string | undefined, statusCode: number) {
  const req = {
    originalUrl,
    method: 'GET',
    baseUrl: '',
    route: routePath ? { path: routePath } : undefined,
  };
  const res = Object.assign(new EventEmitter(), { statusCode });
  const next = jest.fn() as NextFunction;
  httpMetricsMiddleware(req as unknown as Request, res as unknown as Response, next);
  res.emit('finish');
  expect(next).toHaveBeenCalled();
}

describe('httpMetricsMiddleware', () => {
  beforeEach(() => httpRequestDuration.reset());

  it('mide con la plantilla de ruta, no con la URL concreta', async () => {
    call('/api/orders/123?x=1', '/api/orders/:id', 200);
    call('/api/orders/456', '/api/orders/:id', 404);
    const text = await metricsRegistry.getSingleMetricAsString(
      'techstore_http_request_duration_seconds',
    );
    expect(text).toContain('route="/api/orders/:id",status="200"');
    expect(text).toContain('route="/api/orders/:id",status="404"');
    expect(text).not.toContain('/api/orders/123');
  });

  it('ignora /health y /metrics', async () => {
    call('/health', '/health', 200);
    call('/metrics?x', '/metrics', 200);
    const json = await metricsRegistry.getMetricsAsJSON();
    const hist = json.find((m) => m.name === 'techstore_http_request_duration_seconds');
    expect(hist?.values ?? []).toHaveLength(0);
  });
});
