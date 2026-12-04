import { BrowserEvents, emit } from '@techstore/session';
import { useSyncExternalStore } from 'react';
import { STORAGE_KEY, addItem, parseStored, setQuantity, summarize, type CartItem } from './cart';
import type { CartItemAddedDetail } from '@techstore/session';

type Listener = () => void;

/**
 * Estado del carrito: vive en este remote y se persiste en localStorage. Cada cambio se
 * anuncia con cart:updated (y cart:cleared al vaciarlo) para el resto de MFEs.
 */
class CartStore {
  private items: CartItem[] = parseStored(localStorage.getItem(STORAGE_KEY));
  private readonly listeners = new Set<Listener>();

  getSnapshot = (): CartItem[] => this.items;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  add(detail: CartItemAddedDetail) {
    this.commit(addItem(this.items, detail));
  }

  setQuantity(productId: string, quantity: number) {
    this.commit(setQuantity(this.items, productId, quantity));
  }

  clear(reason: 'checkout' | 'user') {
    this.commit([]);
    emit(BrowserEvents.CartCleared, { reason });
  }

  /** Recarga desde localStorage (cambios hechos en otra pestaña). */
  reload() {
    this.items = parseStored(localStorage.getItem(STORAGE_KEY));
    this.notify();
  }

  announce() {
    emit(BrowserEvents.CartUpdated, summarize(this.items));
  }

  private commit(items: CartItem[]) {
    this.items = items;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    this.notify();
  }

  private notify() {
    this.listeners.forEach((l) => l());
    this.announce();
  }
}

export const cartStore = new CartStore();

export function useCart(): CartItem[] {
  return useSyncExternalStore(cartStore.subscribe, cartStore.getSnapshot);
}
