// make alert-test: detiene Inventory y comprueba que la alerta ServiceDown pasa a firing en
// Alertmanager y que alert-logger la registra en JSON. Al terminar (o si falla) levanta
// Inventory de nuevo. Tarda unos 2 minutos (for: 1m más el refresco del DNS y la evaluación).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const COMPOSE = (
  process.env.COMPOSE ?? 'docker compose --env-file .env -f infra/docker-compose.yml'
)
  .split(/\s+/)
  .filter(Boolean);
const ALERTMANAGER =
  process.env.ALERTMANAGER_URL ?? `https://localhost:${process.env.ALERTMANAGER_PORT ?? 9093}`;
const TIMEOUT_MS = Number(process.env.ALERT_TEST_TIMEOUT_S ?? 240) * 1000;
const SERVICE = 'inventory';

const compose = (...args) =>
  execFileSync(COMPOSE[0], [...COMPOSE.slice(1), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
const step = (msg) => console.log(`[alert-test] ${msg}`);

async function serviceDownInAlertmanager() {
  const filter = encodeURIComponent(`alertname="ServiceDown"`);
  const res = await fetch(`${ALERTMANAGER}/api/v2/alerts?active=true&filter=${filter}`);
  if (!res.ok) throw new Error(`Alertmanager respondió ${res.status}`);
  return (await res.json()).find(
    (a) => a.labels.service === SERVICE && a.status.state === 'active',
  );
}

function serviceDownInAlertLogger(since) {
  return compose('logs', '--no-log-prefix', '--since', since, 'alert-logger')
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l))
    .find(
      (l) =>
        l.message === 'alerta' &&
        l.alertname === 'ServiceDown' &&
        l.status === 'firing' &&
        l.alertService === SERVICE,
    );
}

async function waitFor(fn, what) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error(`Timeout (${TIMEOUT_MS / 1000} s) esperando: ${what}`);
}

const started = new Date().toISOString();
let failed = false;
try {
  if (await serviceDownInAlertmanager())
    throw new Error('ServiceDown ya estaba activa antes de la prueba');
  step(`deteniendo ${SERVICE}`);
  compose('stop', SERVICE);
  const t0 = Date.now();
  const alert = await waitFor(serviceDownInAlertmanager, 'ServiceDown activa en Alertmanager');
  step(
    `Alertmanager: ServiceDown firing para ${SERVICE} a los ${Math.round((Date.now() - t0) / 1000)} s (desde ${alert.startsAt})`,
  );
  const line = await waitFor(
    async () => serviceDownInAlertLogger(started),
    'ServiceDown en alert-logger',
  );
  step(`alert-logger: ${JSON.stringify(line)}`);
} catch (err) {
  failed = true;
  console.error(`[alert-test] FALLO: ${err.message}`);
} finally {
  step(`levantando ${SERVICE}`);
  compose('up', '-d', '--wait', SERVICE);
}
step(failed ? 'resultado: FALLO' : 'resultado: OK');
process.exit(failed ? 1 : 0);
