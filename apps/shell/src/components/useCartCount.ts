import { BrowserEvents, on } from '@techstore/session';
import { useSyncExternalStore } from 'react';

let count: number | null = null;
const listeners = new Set<() => void>();
let tracking = false;

const set = (next: number) => {
  count = next;
  listeners.forEach((l) => l());
};

/**
 * El Shell solo se entera del carrito por eventos del navegador. Se registra al arrancar
 * (antes que el runtime del carrito) para no perder el primer cart:updated.
 */
export function trackCartCount(): void {
  if (tracking) return;
  tracking = true;
  on(BrowserEvents.CartUpdated, (d) => set(d.count));
  on(BrowserEvents.CartCleared, () => set(0));
}

/** Contador para la navbar; null si el carrito no ha dado señales (remote no disponible). */
export function useCartCount(): number | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => count,
  );
}
