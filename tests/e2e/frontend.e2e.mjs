// E2E del frontend (Playwright + node:test) contra el stack levantado: el navegador solo habla
// con el Shell (:3000), el remote mfe-catalog (:3001) y Kong (:8000).
// Comprueba registro, login, navegación del catálogo y el fallback cuando el remote se apaga.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const SHELL = process.env.E2E_SHELL_URL ?? 'http://localhost:3000';
const REMOTE = process.env.E2E_MFE_CATALOG_URL ?? 'http://localhost:3001';
const CART = process.env.E2E_MFE_CART_URL ?? 'http://localhost:3002';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const COMPOSE = ['compose', '--env-file', '.env', '-f', 'infra/docker-compose.yml'];

const compose = (...args) =>
  execFileSync('docker', [...COMPOSE, ...args], { cwd: ROOT, stdio: 'pipe' });

async function waitHealthy(url, up, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await fetch(`${url}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok === up) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} no quedó ${up ? 'arriba' : 'abajo'}`);
}

describe('Frontend: Shell + mfe-catalog', () => {
  let browser;
  let page;
  const email = `e2e-${Date.now()}@techstore.dev`;
  const password = 'Secreta123!';

  before(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
  });

  after(async () => {
    await browser?.close();
    compose('start', 'mfe-catalog');
    await waitHealthy(REMOTE, true);
  });

  it('registro e inicio de sesión desde el Shell', async () => {
    await page.goto(`${SHELL}/register`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('button', { name: 'Crear cuenta' }).click();

    await page.waitForURL(`${SHELL}/login`);
    await page.getByText(`Cuenta ${email} creada`).waitFor();
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Contraseña').fill(password);
    await page.getByRole('button', { name: 'Entrar' }).click();

    await page.waitForURL(`${SHELL}/catalog`);
    assert.equal(await page.getByTestId('nav-user').textContent(), email);
  });

  it('navega el catálogo remoto: listado, paginación, filtro, búsqueda y detalle', async () => {
    await page.getByTestId('product-card').first().waitFor();
    assert.equal(await page.getByTestId('product-card').count(), 12);
    assert.equal(await page.getByTestId('page-indicator').textContent(), 'Página 1 de 3');
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await page.getByText('Página 2 de 3').waitFor();

    await page.getByLabel('Categoría').selectOption('monitores');
    await page.waitForURL(/category=monitores/);
    await page.getByText('Página 2 de 3').waitFor({ state: 'detached' });
    const text = await page.getByTestId('product-card').first().textContent();
    assert.match(text, /monitores/);

    await page.getByLabel('Categoría').selectOption('');
    await page.getByLabel('Buscar').fill('x1 carbon');
    await page
      .getByTestId('results-count')
      .filter({ hasText: /^1 producto$/ })
      .waitFor();
    await page.getByTestId('product-link').click();
    await page.waitForURL(/\/catalog\/[0-9a-f-]{36}$/);
    assert.match(await page.getByTestId('product-name').textContent(), /X1 Carbon/i);

    await page.getByRole('link', { name: '← Volver al catálogo' }).click();
    await page.waitForURL(`${SHELL}/catalog`);
  });

  it('la cuenta se lee de /auth/me con el JWT de la sesión', async () => {
    await page.getByTestId('nav-user').click();
    assert.equal(await page.getByTestId('account-email').textContent(), email);
  });

  it('si mfe-cart se apaga, el catálogo sigue y avisa de que el carrito no está disponible', async () => {
    compose('stop', 'mfe-cart');
    try {
      await waitHealthy(CART, false);
      const fresh = await browser.newPage();
      await fresh.goto(`${SHELL}/catalog`);
      await fresh.getByTestId('add-to-cart').first().click();
      await fresh.getByText('El carrito no está disponible ahora mismo.').waitFor();
      assert.equal(await fresh.getByTestId('cart-count').count(), 0);
      await fresh.close();
    } finally {
      compose('start', 'mfe-cart');
      await waitHealthy(CART, true);
    }
  });

  it('si mfe-catalog se apaga, el Shell sigue funcionando y muestra el fallback', async () => {
    compose('stop', 'mfe-catalog');
    await waitHealthy(REMOTE, false);

    const fresh = await browser.newPage();
    await fresh.goto(`${SHELL}/catalog`);
    await fresh.getByTestId('remote-fallback').waitFor();
    assert.match(await fresh.getByTestId('remote-fallback').textContent(), /no está disponible/);

    await fresh.getByRole('link', { name: 'Inicio' }).click();
    await fresh.getByRole('heading', { name: 'Bienvenido a TechStore' }).waitFor();
    await fresh.getByRole('link', { name: 'Iniciar sesión' }).click();
    await fresh.getByRole('button', { name: 'Entrar' }).waitFor();
    await fresh.close();
  });
});
