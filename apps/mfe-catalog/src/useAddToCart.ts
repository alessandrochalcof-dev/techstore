import { BrowserEvents, emit, on } from '@techstore/session';
import { useEffect, useRef, useState } from 'react';
import type { Product } from './api/catalog';

export type AddState = 'idle' | 'added' | 'unavailable';

/** Tiempo máximo para que el carrito confirme con cart:updated. */
export const CART_ACK_MS = 1500;

/**
 * Añade al carrito emitiendo cart:item-added. El catálogo no conoce el carrito: considera
 * hecha la operación cuando llega cart:updated; si no llega, el carrito no está disponible.
 */
export function useAddToCart() {
  const [state, setState] = useState<AddState>('idle');
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const cleanup = useRef<() => void>(() => {});

  useEffect(
    () => () => {
      cleanup.current();
      timers.current.forEach(clearTimeout);
    },
    [],
  );

  const add = (product: Product, quantity = 1) => {
    cleanup.current();
    timers.current.forEach(clearTimeout);
    const finish = (next: AddState) => {
      cleanup.current();
      clearTimeout(ackTimer);
      setState(next);
      timers.current = [setTimeout(() => setState('idle'), 2000)];
    };
    const off = on(BrowserEvents.CartUpdated, () => finish('added'));
    const ackTimer = setTimeout(() => finish('unavailable'), CART_ACK_MS);
    cleanup.current = off;
    emit(BrowserEvents.CartItemAdded, {
      productId: product.id,
      name: product.name,
      priceCents: product.priceCents,
      imageUrl: product.imageUrl,
      quantity,
    });
  };

  return { state, add };
}
