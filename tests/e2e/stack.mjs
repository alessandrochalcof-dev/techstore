// Utilidades para manipular el stack desde las pruebas e2e (parar/arrancar remotes).
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const COMPOSE = ['compose', '--env-file', '.env', '-f', 'infra/docker-compose.yml'];

export const compose = (...args) =>
  execFileSync('docker', [...COMPOSE, ...args], { cwd: ROOT, stdio: 'pipe' });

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
