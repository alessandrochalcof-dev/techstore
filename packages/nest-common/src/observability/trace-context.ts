import { ROOT_CONTEXT, context, propagation, trace } from '@opentelemetry/api';

/** Cabeceras W3C (traceparent/tracestate) del contexto activo, para guardarlas o enviarlas. */
export function captureTraceContext(): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier;
}

/** Contexto padre a partir de cabeceras (de un mensaje o del outbox). */
export function contextFromCarrier(carrier: Record<string, unknown> | null | undefined) {
  if (!carrier) return ROOT_CONTEXT;
  const strings: Record<string, string> = {};
  for (const [k, v] of Object.entries(carrier)) {
    if (typeof v === 'string') strings[k] = v;
    else if (Buffer.isBuffer(v)) strings[k] = v.toString();
  }
  return propagation.extract(ROOT_CONTEXT, strings);
}

export const messagingTracer = () => trace.getTracer('@techstore/nest-common/messaging');
