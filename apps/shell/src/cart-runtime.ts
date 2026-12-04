/** Tiempo máximo que el Shell espera al runtime del carrito antes de pintar. */
const CART_RUNTIME_TIMEOUT_MS = 3000;

/**
 * Arranca el runtime del carrito (expuesto por mfe-cart) antes del primer render, para que
 * ningún cart:item-added se emita sin nadie escuchando. Si el remote no responde a tiempo,
 * el Shell arranca igual: la navbar no muestra contador y el catálogo avisa al añadir.
 */
export function startCartRuntime(): Promise<void> {
  const load = import('mfeCart/runtime').then((m) => {
    m.startCartRuntime();
  });
  const timeout = new Promise<void>((_, reject) =>
    setTimeout(() => reject(new Error('timeout')), CART_RUNTIME_TIMEOUT_MS),
  );
  return Promise.race([load, timeout]).catch((err: Error) =>
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'runtime del carrito no disponible',
        error: err.message,
      }),
    ),
  );
}
