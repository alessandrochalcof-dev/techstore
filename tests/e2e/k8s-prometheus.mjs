// Acceso a Prometheus del clúster desde las pruebas: no está publicado fuera, así que se abre
// un `kubectl port-forward` temporal al Service (solo en 127.0.0.1) y se cierra al terminar.
import { execFileSync, spawn } from 'node:child_process';

export const CONTEXT = process.env.E2E_KUBE_CONTEXT ?? 'k3d-techstore';
const PORT = Number(process.env.E2E_PROMETHEUS_LOCAL_PORT ?? 19090);
export const PROMETHEUS = `http://127.0.0.1:${PORT}`;

export const kubectl = (ns, args, input) =>
  execFileSync('kubectl', ['--context', CONTEXT, '-n', ns, ...args], {
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' },
  }).toString();

export async function waitFor(fn, what, timeoutMs = 60000, everyMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn().catch(() => undefined);
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  throw new Error(`Timeout esperando: ${what}`);
}

/** Abre el port-forward a Prometheus; devuelve la función que lo cierra. */
export async function openPrometheus() {
  const child = spawn(
    'kubectl',
    [
      '--context',
      CONTEXT,
      '-n',
      'monitoring',
      'port-forward',
      'svc/kps-prometheus',
      `${PORT}:9090`,
      '--address',
      '127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  await waitFor(
    async () => ((await fetch(`${PROMETHEUS}/-/ready`)).ok ? true : undefined),
    'port-forward a Prometheus',
    30000,
    500,
  );
  return () => child.kill();
}

/** Consulta instantánea: devuelve el vector de resultados. */
export async function query(expr) {
  const res = await fetch(`${PROMETHEUS}/api/v1/query?query=${encodeURIComponent(expr)}`);
  const body = await res.json();
  if (body.status !== 'success') throw new Error(`${expr}: ${body.error}`);
  return body.data.result;
}

export const api = async (path) =>
  (await (await fetch(`${PROMETHEUS}/api/v1/${path}`)).json()).data;
