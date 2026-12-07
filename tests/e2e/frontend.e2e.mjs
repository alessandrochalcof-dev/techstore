// E2E del frontend (Playwright + node:test) contra el stack levantado: el navegador solo habla
// con el Shell (:3000), el remote mfe-catalog (:3001) y Kong (:8000).
// Comprueba registro, login, navegación del catálogo y el fallback cuando el remote se apaga.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { launchBrowser } from './browser.mjs';
import { loginInBrowser, registerInBrowser } from './keycloak.mjs';
import { startService, stopService, waitHealthy } from './stack.mjs';

const SHELL = process.env.E2E_SHELL_URL ?? 'https://localhost';
const REMOTE = process.env.E2E_MFE_CATALOG_URL ?? 'https://localhost/mfe/catalog';
const CART = process.env.E2E_MFE_CART_URL ?? 'https://localhost/mfe/cart';
describe('Frontend: Shell + mfe-catalog', () => {
  let browser;
  let page;
  const email = `e2e-${Date.now()}@techstore.dev`;
  const password = 'Secreta123!';

  before(async () => {
    browser = await launchBrowser();
    page = await browser.newPage();
  });

  after(async () => {
    await browser?.close();
    startService('mfe-catalog');
    await waitHealthy(REMOTE, true);
  });

  it('registro e inicio de sesión desde el Shell', async () => {
    // Registro en Keycloak: vuelve al Shell ya con sesión (el Shell nunca ve la contraseña).
    await registerInBrowser(page, SHELL, { email, password });
    assert.equal(await page.getByTestId('nav-user').textContent(), email);
    // Cerrar sesión (end_session de Keycloak) y volver a entrar con el formulario de login.
    await page.getByRole('button', { name: 'Salir' }).click();
    await page.getByRole('link', { name: 'Iniciar sesión' }).first().waitFor();
    await loginInBrowser(page, SHELL, { email, password });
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
    stopService('mfe-cart');
    try {
      await waitHealthy(CART, false);
      const fresh = await browser.newPage();
      await fresh.goto(`${SHELL}/catalog`);
      await fresh.getByTestId('add-to-cart').first().click();
      await fresh.getByText('El carrito no está disponible ahora mismo.').waitFor();
      assert.equal(await fresh.getByTestId('cart-count').count(), 0);
      await fresh.close();
    } finally {
      startService('mfe-cart');
      await waitHealthy(CART, true);
    }
  });

  it('si mfe-catalog se apaga, el Shell sigue funcionando y muestra el fallback', async () => {
    stopService('mfe-catalog');
    await waitHealthy(REMOTE, false);

    const fresh = await browser.newPage();
    await fresh.goto(`${SHELL}/catalog`);
    await fresh.getByTestId('remote-fallback').waitFor();
    assert.match(await fresh.getByTestId('remote-fallback').textContent(), /no está disponible/);

    await fresh.getByRole('link', { name: 'Inicio' }).click();
    await fresh.getByRole('heading', { name: 'Bienvenido a TechStore' }).waitFor();
    await fresh.getByRole('link', { name: 'Iniciar sesión' }).click();
    // El login ya no es un formulario propio: el Shell redirige a Keycloak.
    await fresh.waitForURL(/\/realms\/techstore\/protocol\/openid-connect\/auth/);
    await fresh.locator('#kc-login').waitFor();
    await fresh.close();
  });
});
