// E2E de compra en el navegador (Playwright + node:test) contra el stack levantado:
// registro de un cliente nuevo → compra CONFIRMED; stock insuficiente → CANCELLED; remote caído.
// Catálogo → Carrito solo por CustomEvent, checkout validado, pedido en vivo por SSE.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { chromium } from 'playwright';
import { compose, waitHealthy } from './stack.mjs';
import { productInStock } from './stock.mjs';

const SHELL = process.env.E2E_SHELL_URL ?? 'http://localhost:3000';
const ORDERS_REMOTE = process.env.E2E_MFE_ORDERS_URL ?? 'http://localhost:3003';
const EMAIL = `comprador-${Date.now()}@techstore.dev`;
const PASSWORD = 'Compra-E2E-2026';
const MFE_EVENTS = ['cart:item-added', 'cart:updated', 'cart:cleared', 'order:created'];

describe('Compra desde el navegador: carrito, checkout y pedido en vivo', () => {
  let browser;
  let page;
  let product;

  /** Estados por los que pasa el badge del pedido sin recargar la página. */
  async function watchStatus() {
    await page.evaluate(() => {
      window.__noReload = true;
      window.__statuses = [];
      const record = () => {
        const s = document.querySelector('[data-testid="order-status"]')?.dataset.status;
        if (s && window.__statuses.at(-1) !== s) window.__statuses.push(s);
      };
      record();
      new MutationObserver(record).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      });
    });
  }

  async function finalStatus() {
    await page.waitForFunction(
      () => ['CONFIRMED', 'CANCELLED'].includes(window.__statuses?.at(-1)),
      null,
      { timeout: 30000 },
    );
    return page.evaluate(() => ({ statuses: window.__statuses, noReload: window.__noReload }));
  }

  async function addFromSearch(query) {
    await page.getByRole('link', { name: 'Catálogo' }).click();
    await page.getByLabel('Buscar').fill(query);
    await page
      .getByTestId('results-count')
      .filter({ hasText: /^1 producto$/ })
      .waitFor();
  }

  async function checkout(paymentLabel = /Visa de prueba/) {
    await page.getByRole('link', { name: /^Carrito/ }).click();
    await page.getByRole('button', { name: 'Ir a pagar' }).click();
    await page.getByRole('button', { name: 'Confirmar compra' }).click();
    // Validación en cliente: no se envía nada con el formulario vacío.
    await page.getByText('Escribe tu nombre completo').waitFor();
    assert.match(page.url(), /\/cart\/checkout$/);

    await page.getByLabel('Nombre completo').fill('Cliente E2E');
    await page.getByLabel('Dirección').fill('Av. Túpac Amaru 210');
    await page.getByLabel('Ciudad').fill('Lima');
    await page.getByLabel('Teléfono').fill('+51 987654321');
    await page.getByLabel(paymentLabel).check();
    await page.getByLabel('Acepto las condiciones de compra').check();
    await page.getByRole('button', { name: 'Confirmar compra' }).click();
    await page.waitForURL(/\/orders\/[0-9a-f-]{36}$/);
    await page.getByTestId('order-status').waitFor();
    await watchStatus();
  }

  before(async () => {
    product = await productInStock({ min: 2 });
    browser = await chromium.launch();
    page = await browser.newPage();
    // Registra los CustomEvent entre MFEs para comprobar que son la vía de comunicación.
    await page.addInitScript((names) => {
      window.__mfeEvents = [];
      for (const n of names)
        window.addEventListener(n, (e) => window.__mfeEvents.push([n, e.detail]));
    }, MFE_EVENTS);

    // Cliente nuevo: registro desde el Shell y luego inicio de sesión.
    await page.goto(`${SHELL}/register`);
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Crear cuenta' }).click();
    await page.waitForURL(`${SHELL}/login`);
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Contraseña').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await page.waitForURL(`${SHELL}/catalog`);
  });

  after(() => browser?.close());

  it('añadir desde el catálogo sube el contador del Shell vía CustomEvent', async () => {
    await page.getByTestId('cart-count').filter({ hasText: /^0$/ }).waitFor();
    await addFromSearch(product.name);
    await page.getByTestId('add-to-cart').click();
    await page.getByTestId('cart-count').filter({ hasText: /^1$/ }).waitFor();
    await page.getByRole('button', { name: 'Añadido ✓' }).waitFor();
    await page.getByTestId('add-to-cart').click();
    await page.getByTestId('cart-count').filter({ hasText: /^2$/ }).waitFor();

    const events = await page.evaluate(() => window.__mfeEvents);
    const added = events.filter(([n]) => n === 'cart:item-added');
    assert.equal(added.length, 2);
    assert.equal(added[0][1].name, product.name);
    assert.deepEqual(events.filter(([n]) => n === 'cart:updated').at(-1)[1].count, 2);
  });

  it('el carrito persiste en localStorage al recargar', async () => {
    await page.reload();
    await page.getByTestId('cart-count').filter({ hasText: /^2$/ }).waitFor();
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('techstore.cart.v1')));
    assert.equal(stored[0].quantity, 2);
  });

  it('checkout: el pedido pasa de PENDING a CONFIRMED en vivo (SSE, sin recargar)', async () => {
    await checkout();
    const { statuses, noReload } = await finalStatus();
    assert.deepEqual(statuses, ['PENDING', 'CONFIRMED']);
    assert.equal(noReload, true);
    await page.getByTestId('cart-count').filter({ hasText: /^0$/ }).waitFor();
    await page.getByTestId('order-toast').waitFor();
    const names = (await page.evaluate(() => window.__mfeEvents)).map(([n]) => n);
    assert.ok(names.includes('cart:cleared') && names.includes('order:created'));
  });

  it('stock insuficiente: el pedido pasa a CANCELLED con su motivo', async () => {
    await addFromSearch('playstation 5');
    await page.getByTestId('product-link').click();
    await page.getByTestId('detail-quantity').selectOption('3');
    await page.getByTestId('add-to-cart').click();
    await page.getByTestId('cart-count').filter({ hasText: /^3$/ }).waitFor();

    await checkout();
    const { statuses, noReload } = await finalStatus();
    assert.deepEqual(statuses, ['PENDING', 'CANCELLED']);
    assert.equal(noReload, true);
    assert.match(
      await page.getByTestId('cancel-reason').textContent(),
      /stock insuficiente para PlayStation 5.*pedidos 3/i,
    );
  });

  it('la lista de pedidos muestra los estados', async () => {
    await page.getByRole('link', { name: 'Mis pedidos', exact: true }).click();
    await page.getByTestId('order-row').first().waitFor();
    const statuses = await page
      .getByTestId('order-row')
      .locator('[data-testid="order-status"]')
      .evaluateAll((els) => els.map((e) => e.dataset.status));
    // Cliente recién registrado: exactamente sus dos pedidos, el más reciente primero.
    assert.deepEqual(statuses, ['CANCELLED', 'CONFIRMED']);
  });

  it('si mfe-orders se cae, catálogo y carrito siguen funcionando', async () => {
    compose('stop', 'mfe-orders');
    try {
      await waitHealthy(ORDERS_REMOTE, false);
      // Misma sesión, recarga completa: el remote ya no se puede cargar.
      const fresh = page;
      await fresh.goto(`${SHELL}/orders`);
      await fresh.getByTestId('remote-fallback').waitFor();
      await fresh.getByRole('link', { name: 'Catálogo', exact: true }).click();
      await fresh.getByTestId('add-to-cart').first().click();
      await fresh.getByTestId('cart-count').filter({ hasText: /^1$/ }).waitFor();
      await fresh.getByRole('link', { name: /^Carrito/ }).click();
      await fresh.getByRole('button', { name: 'Ir a pagar' }).waitFor();
    } finally {
      compose('start', 'mfe-orders');
      await waitHealthy(ORDERS_REMOTE, true);
    }
  });
});
