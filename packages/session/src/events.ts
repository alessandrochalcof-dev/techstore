/**
 * Contrato de eventos del navegador (CustomEvent sobre window) entre microfrontends.
 * Es la única vía de comunicación entre MFEs, junto con el store de sesión del Shell.
 */
export const BrowserEvents = {
  /** Catálogo → Carrito: añadir unidades de un producto. */
  CartItemAdded: 'cart:item-added',
  /** Carrito → Shell y demás: nuevo resumen (contador de la navbar). */
  CartUpdated: 'cart:updated',
  /** Carrito → todos: el carrito se vació (tras el checkout o por el usuario). */
  CartCleared: 'cart:cleared',
  /** Carrito → Shell y Pedidos: se creó un pedido. */
  OrderCreated: 'order:created',
} as const;

export interface CartItemAddedDetail {
  productId: string;
  name: string;
  priceCents: number;
  imageUrl: string;
  quantity: number;
}

export interface BrowserEventMap {
  'cart:item-added': CartItemAddedDetail;
  'cart:updated': { count: number; totalCents: number };
  'cart:cleared': { reason: 'checkout' | 'user' };
  'order:created': { orderId: string; totalCents: number };
}

export type BrowserEventName = keyof BrowserEventMap;

export function emit<K extends BrowserEventName>(type: K, detail: BrowserEventMap[K]): void {
  window.dispatchEvent(new CustomEvent(type, { detail }));
}

/** Suscribe un handler y devuelve la función para cancelar la suscripción. */
export function on<K extends BrowserEventName>(
  type: K,
  handler: (detail: BrowserEventMap[K]) => void,
): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<BrowserEventMap[K]>).detail);
  window.addEventListener(type, listener);
  return () => window.removeEventListener(type, listener);
}
