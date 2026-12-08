// Alerta de punta a punta en el clúster (make k8s-alert-test): se escala un servicio a 0, se
// espera a que ServiceDown se dispare en Prometheus y a que Alertmanager la entregue al webhook
// de alert-logger, que la registra en su log. Al final se restauran las réplicas.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { kubectl, openPrometheus, query, waitFor } from './k8s-prometheus.mjs';

const SERVICE = process.env.E2E_ALERT_SERVICE ?? 'payment';

describe(`Alerta ServiceDown al escalar ${SERVICE} a 0`, () => {
  let close;
  let replicas;
  let since;

  before(async () => {
    close = await openPrometheus();
    replicas = kubectl('techstore-apps', [
      'get',
      'deployment',
      SERVICE,
      '-o',
      'jsonpath={.spec.replicas}',
    ]);
    since = new Date().toISOString();
    kubectl('techstore-apps', ['scale', 'deployment', SERVICE, '--replicas=0']);
  });

  after(() => {
    kubectl('techstore-apps', ['scale', 'deployment', SERVICE, `--replicas=${replicas}`]);
    kubectl('techstore-apps', ['rollout', 'status', `deployment/${SERVICE}`, '--timeout=180s']);
    close?.();
  });

  it('Prometheus dispara ServiceDown (pending → firing tras 1 minuto)', async () => {
    const firing = await waitFor(
      async () =>
        (
          await query(`ALERTS{alertname="ServiceDown", service="${SERVICE}", alertstate="firing"}`)
        )[0],
      'ServiceDown en firing',
      240000,
      5000,
    );
    assert.equal(firing.metric.severity, 'critical');
  });

  it('alert-logger registra la alerta recibida de Alertmanager', async () => {
    const line = await waitFor(
      async () =>
        kubectl('monitoring', ['logs', 'deployment/alert-logger', `--since-time=${since}`])
          .split('\n')
          .find((l) => l.includes('ServiceDown') && l.includes(SERVICE) && l.includes('firing')),
      'ServiceDown en el log de alert-logger',
      120000,
      5000,
    );
    console.log(`  alert-logger: ${line.slice(0, 300)}`);
    assert.match(line, /ServiceDown/);
  });
});
