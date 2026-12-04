import { BrowserEvents, on } from '@techstore/session';
import { STORAGE_KEY } from './cart';
import { cartStore } from './store';

let stopFn: (() => void) | null = null;

/**
 * Parte sin UI del carrito que el Shell arranca al cargar: recibe cart:item-added desde
 * cualquier MFE y anuncia el estado inicial (contador de la navbar). Idempotente.
 */
export function startCartRuntime(): () => void {
  if (!stopFn) {
    const offAdded = on(BrowserEvents.CartItemAdded, (d) => cartStore.add(d));
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) cartStore.reload();
    };
    window.addEventListener('storage', onStorage);
    stopFn = () => {
      offAdded();
      window.removeEventListener('storage', onStorage);
      stopFn = null;
    };
  }
  cartStore.announce();
  return () => stopFn?.();
}
