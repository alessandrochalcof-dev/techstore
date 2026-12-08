// Observabilidad del clúster (make k8s-monitor-test): todos los targets de Prometheus en `up`,
// ningún scrape sin verificar TLS, reglas cargadas, dashboards provisionados y con datos tras una
// compra, y /metrics inaccesible desde fuera.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { keycloakToken } from './keycloak.mjs';
import { api, kubectl, openPrometheus, query, waitFor } from './k8s-prometheus.mjs';
import { ROOT } from './stack.mjs';
import { productInStock } from './stock.mjs';

const PUBLIC = process.env.E2E_PUBLIC_URL ?? 'https://localhost';
const API = process.env.E2E_API_URL ?? `${PUBLIC}/api`;
const JOBS = [
  'services',
  'kong',
  'keycloak',
  'rabbitmq',
  'rabbitmq-queues',
  'postgres',
  'redis',
  'waf',
  'waf-responses',
  'kubelet',
  'node-exporter',
  'kube-state-metrics',
];
const DASHBOARD_DIRS = [
  'infra/observability/grafana/dashboards',
  'deploy/k8s/components/observability/dashboards',
];
// Paneles que aquí no pueden tener datos: contenedores de Docker Compose (los cubre el dashboard
// de Kubernetes con las métricas del kubelet) y el HPA, que aún no existe en el clúster.
// Tampoco la lista de alertas activas: sin incidentes está vacía, y eso es lo correcto.
const NOT_APPLICABLE = /name=~"techstore-|horizontalpodautoscaler|^ALERTS\{/;

describe('Observabilidad en el clúster', () => {
  let close;
  before(async () => {
    close = await openPrometheus();
  });
  after(() => close?.());

  it('todos los targets están en up y cubren todos los componentes', async () => {
    const targets = await waitFor(
      async () => {
        const { activeTargets } = await api('targets?state=active');
        return activeTargets.every((t) => t.health === 'up') ? activeTargets : undefined;
      },
      'todos los targets en up',
      120000,
      5000,
    ).catch(async () => {
      const { activeTargets } = await api('targets?state=active');
      const down = activeTargets.filter((t) => t.health !== 'up');
      assert.fail(
        `targets caídos: ${down.map((t) => `${t.labels.job} ${t.scrapeUrl} → ${t.lastError}`).join('; ')}`,
      );
    });
    const jobs = new Set(targets.map((t) => t.labels.job));
    for (const job of JOBS) assert.ok(jobs.has(job), `falta el job ${job}`);
    const services = new Set(
      targets.filter((t) => t.labels.job === 'services').map((t) => t.labels.service),
    );
    assert.deepEqual([...services].sort(), [
      'catalog',
      'inventory',
      'notification',
      'order',
      'payment',
    ]);
    const nodes = targets.filter((t) => t.labels.job === 'node-exporter').length;
    assert.equal(nodes, 3, 'node-exporter en los 3 nodos');
    console.log(
      `  ${targets.length} targets en up, ${jobs.size} jobs: ${[...jobs].sort().join(', ')}`,
    );
  });

  it('ningún scrape desactiva la verificación TLS y los HTTPS usan una CA', async () => {
    const gz = kubectl('monitoring', [
      'get',
      'secret',
      'prometheus-kps-prometheus',
      '-o',
      'jsonpath={.data.prometheus\\.yaml\\.gz}',
    ]);
    const config = gunzipSync(Buffer.from(gz, 'base64')).toString();
    assert.doesNotMatch(config, /insecure_skip_verify:\s*true/);
    const https = config.split(/\n- job_name: /).filter((job) => /\n  scheme: https/.test(job));
    assert.ok(https.length >= 10, `jobs HTTPS: ${https.length}`);
    for (const job of https) assert.match(job, /ca_file: |ca: /, job.split('\n')[0]);
    const monitors = kubectl('monitoring', ['get', 'servicemonitors', '-A', '-o', 'json']);
    assert.doesNotMatch(monitors, /"insecureSkipVerify":\s*true/);
  });

  it('reglas de alerta de TechStore y de Kubernetes cargadas', async () => {
    const { groups } = await api('rules?type=alert');
    const alerts = new Set(groups.flatMap((g) => g.rules.map((r) => r.name)));
    for (const name of [
      'ServiceDown',
      'PostgresDown',
      'HighErrorRate',
      'DLQNotEmpty',
      'OrdersStuckPending',
      'WafBlockSpike',
      'PodCrashLooping',
      'NodeNotReady',
      'DeploymentReplicasMismatch',
      'HPAMaxedOut',
    ])
      assert.ok(alerts.has(name), `falta la alerta ${name}`);
    const bad = groups.flatMap((g) => g.rules).filter((r) => r.health !== 'ok');
    assert.deepEqual(
      bad.map((r) => `${r.name}: ${r.lastError}`),
      [],
    );
  });

  it('Alertmanager envía al webhook de alert-logger por HTTPS con la CA', () => {
    const raw = kubectl('monitoring', [
      'get',
      'secret',
      'alertmanager-kps-alertmanager-generated',
      '-o',
      'jsonpath={.data.alertmanager\\.yaml\\.gz}',
    ]);
    const config = gunzipSync(Buffer.from(raw, 'base64')).toString();
    assert.match(config, /url: https:\/\/alert-logger:8443\/alerts/);
    assert.match(config, /ca_file: \/etc\/alertmanager\/configmaps\/techstore-ca\/ca\.crt/);
    assert.doesNotMatch(config, /insecure_skip_verify:\s*true/);
  });

  it('los dashboards están provisionados en Grafana y muestran datos tras una compra', async () => {
    const files = DASHBOARD_DIRS.flatMap((dir) =>
      readdirSync(`${ROOT}${dir}`).map((f) => `${ROOT}${dir}/${f}`),
    );
    const loaded = kubectl('monitoring', [
      'exec',
      'deployment/kps-grafana',
      '-c',
      'grafana-sc-dashboard',
      '--',
      'ls',
      '/tmp/dashboards',
    ]);
    for (const f of files)
      assert.match(loaded, new RegExp(f.split('/').at(-1).replace('.', '\\.')));

    // Una compra confirmada y otra cancelada, y dos peticiones que el WAF bloquea.
    const token = await keycloakToken();
    const product = await productInStock({ min: 1 });
    for (const paymentToken of ['tok_visa', 'tok_chargeDeclined']) {
      const res = await fetch(`${API}/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Client-Platform': 'web',
        },
        body: JSON.stringify({ items: [{ productId: product.id, quantity: 1 }], paymentToken }),
      });
      assert.equal(res.status, 201);
    }
    // Un 403 del propio servicio: el token es válido para Kong, pero Catalog exige rol admin.
    const forbidden = await fetch(`${API}/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'x' }),
    });
    assert.equal(forbidden.status, 403);
    for (let i = 0; i < 2; i++)
      await fetch(`${PUBLIC}/api/products?q=${encodeURIComponent("' OR 1=1--")}`);
    await waitFor(
      async () =>
        (await query('sum(techstore_orders_created_total)'))[0]?.value[1] > 0 ? true : undefined,
      'métricas de la compra en Prometheus',
      90000,
    );
    // Dos scrapes más para que las tasas (rate) tengan dos muestras.
    await new Promise((r) => setTimeout(r, 35000));

    for (const file of files) {
      const dashboard = JSON.parse(readFileSync(file, 'utf8'));
      const exprs = dashboard.panels
        .flatMap((p) => [p, ...(p.panels ?? [])])
        .flatMap((p) => (p.targets ?? []).map((t) => ({ panel: p.title, expr: t.expr })))
        .filter((t) => t.expr && !NOT_APPLICABLE.test(t.expr));
      const empty = [];
      for (const t of exprs) {
        // Variables de tiempo de Grafana → valores fijos equivalentes.
        const expr = t.expr
          .replaceAll('$__rate_interval', '5m')
          .replaceAll('$__interval', '1m')
          .replaceAll('$__range', '30m');
        if ((await query(expr)).length === 0) empty.push(t.panel);
      }
      console.log(
        `  ${dashboard.title}: ${exprs.length - empty.length}/${exprs.length} consultas con datos${empty.length ? ` (vacías: ${[...new Set(empty)].join(', ')})` : ''}`,
      );
      assert.ok(exprs.length > 0, dashboard.title);
      assert.deepEqual(empty, [], `${dashboard.title}: paneles sin datos`);
    }
  });

  it('/metrics no es accesible desde fuera del clúster', async () => {
    for (const path of [
      '/metrics',
      '/api/metrics',
      '/api/orders/metrics',
      '/api/products/metrics',
      '/mfe/catalog/metrics',
      '/stub_status',
    ]) {
      const res = await fetch(`${PUBLIC}${path}`, { redirect: 'manual' });
      const text = await res.text();
      // 200 solo si es el index.html del Shell (ruta desconocida de la SPA), nunca métricas.
      const spa = res.status === 200 && /text\/html/.test(res.headers.get('content-type') ?? '');
      assert.ok(spa || [401, 403, 404].includes(res.status), `${path} → ${res.status}`);
      assert.doesNotMatch(text, /^# (HELP|TYPE) |Active connections/m, `${path} devuelve métricas`);
    }
    // Prometheus, Alertmanager y Grafana no tienen Ingress ni puerto publicado: solo ClusterIP.
    const ingresses = JSON.parse(kubectl('monitoring', ['get', 'ingress', '-o', 'json'])).items;
    assert.equal(ingresses.length, 0);
    const types = kubectl('monitoring', [
      'get',
      'svc',
      '-o',
      'jsonpath={range .items[*]}{.spec.type}{"\\n"}{end}',
    ]);
    assert.deepEqual([...new Set(types.trim().split('\n'))], ['ClusterIP']);
  });
});
