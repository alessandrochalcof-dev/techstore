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

/** Plataformas aceptadas en `client_platform`; cualquier otro valor cuenta como `unknown`. */
export const CLIENT_PLATFORMS = ['web', 'android', 'ios', 'unknown'] as const;
export type ClientPlatform = (typeof CLIENT_PLATFORMS)[number];
export const CLIENT_PLATFORM_HEADER = 'x-client-platform';

/**
 * Lista cerrada para la etiqueta `client_platform` (evita la explosión de cardinalidad): la
 * cabecera X-Client-Platform la controla el cliente, así que nunca se usa su valor tal cual.
 */
export function clientPlatform(header: string | string[] | undefined): ClientPlatform {
  const value = (Array.isArray(header) ? header[0] : header)?.trim().toLowerCase();
  return (CLIENT_PLATFORMS as readonly string[]).includes(value ?? '')
    ? (value as ClientPlatform)
    : 'unknown';
}

const HTTP_LABELS = ['method', 'route', 'status', 'client_platform'] as const;

/** RED: peticiones (rate y errores) por método, ruta, estado y plataforma. */
export const httpRequestsTotal = new Counter({
  name: 'techstore_http_requests_total',
  help: 'Peticiones HTTP atendidas',
  labelNames: HTTP_LABELS,
  registers: [metricsRegistry],
});

/** RED: duración (histograma) con las mismas etiquetas. */
export const httpRequestDuration = new Histogram({
  name: 'techstore_http_request_duration_seconds',
  help: 'Duración de las peticiones HTTP atendidas',
  labelNames: HTTP_LABELS,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [metricsRegistry],
});

export const eventsPublished = new Counter({
  name: 'techstore_events_published_total',
  help: 'Eventos publicados en el exchange por routing key (result: ok | error)',
  labelNames: ['routing_key', 'result'] as const,
  registers: [metricsRegistry],
});

export const eventsConsumed = new Counter({
  name: 'techstore_events_consumed_total',
  help: 'Eventos consumidos por cola y routing key (result: ok | retry | dlq)',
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
    const labels = {
      method: req.method,
      route: routePath ? `${req.baseUrl}${routePath}` : 'unmatched',
      status: String(res.statusCode),
      client_platform: clientPlatform(req.headers[CLIENT_PLATFORM_HEADER]),
    };
    end(labels);
    httpRequestsTotal.inc(labels);
  });
  next();
}
