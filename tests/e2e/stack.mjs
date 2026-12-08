// Utilidades para manipular el stack desde las pruebas e2e (parar/arrancar remotes).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const COMPOSE = ['compose', '--env-file', '.env', '-f', 'infra/docker-compose.yml'];

export const compose = (...args) =>
  execFileSync('docker', [...COMPOSE, ...args], { cwd: ROOT, stdio: 'pipe' });

// Con E2E_STACK=k8s (make k8s-test) el stack es el clúster de k3d: parar un componente es
// escalar su Deployment a 0 y arrancarlo es devolverle las réplicas que tenía.
const K8S = process.env.E2E_STACK === 'k8s';
const KUBECTL = [
  '--context',
  process.env.E2E_KUBE_CONTEXT ?? 'k3d-techstore',
  '-n',
  'techstore-apps',
];
const kubectl = (...args) =>
  execFileSync('kubectl', [...KUBECTL, ...args], { cwd: ROOT, stdio: 'pipe' }).toString();
const replicasBefore = new Map();

/** Detiene un componente (contenedor de Compose o Deployment del clúster). */
export function stopService(name) {
  if (!K8S) return void compose('stop', name);
  const current = Number(kubectl('get', 'deployment', name, '-o', 'jsonpath={.spec.replicas}'));
  if (current > 0) replicasBefore.set(name, current);
  kubectl('scale', 'deployment', name, '--replicas=0');
}

/** Vuelve a arrancar un componente detenido con stopService. */
export function startService(name) {
  if (!K8S) return void compose('start', name);
  kubectl('scale', 'deployment', name, `--replicas=${replicasBefore.get(name) ?? 1}`);
  kubectl('rollout', 'status', `deployment/${name}`, '--timeout=120s');
}

/** Espera a que `${url}/health` responda (up=true) o deje de responder (up=false). */
export async function waitHealthy(url, up, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) }).then(
      (r) => r.ok,
      () => false,
    );
    if (ok === up) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} no quedó ${up ? 'arriba' : 'abajo'}`);
}
