import type { NextFunction, Request, Response } from 'express';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/** Registro Prometheus del proceso; se expone en GET /metrics (fuera de Kong). */
export const metricsRegistry = new Registry();

let initialized = false;

/** Etiqueta `service` en todas las series y métricas por defecto de Node (una sola vez). */
export function initMetrics(service: string): void {
  if (initialized) return;
  initialized = true;
  metricsRegistry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: metricsRegistry });
}

export const httpRequestDuration = new Histogram({
  name: 'techstore_http_request_duration_seconds',
  help: 'Duración de las peticiones HTTP atendidas',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [metricsRegistry],
});

export const messagesPublished = new Counter({
  name: 'techstore_messages_published_total',
  help: 'Eventos publicados en el exchange (result: ok | error)',
  labelNames: ['routing_key', 'result'] as const,
  registers: [metricsRegistry],
});

export const messagesConsumed = new Counter({
  name: 'techstore_messages_consumed_total',
  help: 'Mensajes consumidos (result: ok | retry | dlq)',
  labelNames: ['queue', 'routing_key', 'result'] as const,
  registers: [metricsRegistry],
});

const IGNORED = new Set(['/health', '/metrics']);

/** Mide cada petición con la ruta de Express (/api/orders/:id), no la URL concreta. */
export function httpMetricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  // originalUrl: dentro del middleware de Nest, req.path es relativo al punto de montaje.
  if (IGNORED.has(req.originalUrl.split('?')[0])) return next();
  const end = httpRequestDuration.startTimer();
  res.on('finish', () => {
    const routePath = (req.route as { path?: string } | undefined)?.path;
    end({
      method: req.method,
      route: routePath ? `${req.baseUrl}${routePath}` : 'unmatched',
      status: String(res.statusCode),
    });
  });
  next();
}
