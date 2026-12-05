import { metricsRegistry } from '@techstore/nest-common';
import { Counter } from 'prom-client';

export const paymentsTotal = new Counter({
  name: 'techstore_payments_total',
  help: 'Cobros simulados por resultado (result: approved | failed)',
  labelNames: ['result'] as const,
  registers: [metricsRegistry],
});

// Ambas series existen desde el arranque (con 0) para paneles y alertas.
for (const result of ['approved', 'failed']) paymentsTotal.inc({ result }, 0);
