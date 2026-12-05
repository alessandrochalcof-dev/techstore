/** Lógica pura del carrito (mismas reglas que el carrito web). */
export interface CartItem {
  productId: string;
  name: string;
  priceCents: number;
  imageUrl: string;
  quantity: number;
}

export type NewCartItem = Omit<CartItem, 'quantity'> & { quantity: number };

/** Límite por producto: coincide con el máximo que acepta POST /api/orders. */
export const MAX_QUANTITY = 20;
export const STORAGE_KEY = 'techstore.cart.v1';

const clamp = (q: number) => Math.min(MAX_QUANTITY, Math.max(1, Math.trunc(q)));

export function addItem(items: CartItem[], add: NewCartItem): CartItem[] {
  const existing = items.find((i) => i.productId === add.productId);
  if (existing) {
    return items.map((i) =>
      i.productId === add.productId
        ? {
            ...i,
            name: add.name,
            priceCents: add.priceCents,
            quantity: clamp(i.quantity + add.quantity),
          }
        : i,
    );
  }
  return [...items, { ...add, quantity: clamp(add.quantity) }];
}

export function setQuantity(items: CartItem[], productId: string, quantity: number): CartItem[] {
  if (quantity < 1) return items.filter((i) => i.productId !== productId);
  return items.map((i) => (i.productId === productId ? { ...i, quantity: clamp(quantity) } : i));
}

export function summarize(items: CartItem[]) {
  return {
    count: items.reduce((n, i) => n + i.quantity, 0),
    totalCents: items.reduce((n, i) => n + i.quantity * i.priceCents, 0),
  };
}

/** Lee el carrito guardado descartando entradas corruptas. */
export function parseStored(raw: string | null): CartItem[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data
      .filter(
        (i): i is CartItem =>
          typeof i?.productId === 'string' &&
          typeof i?.name === 'string' &&
          Number.isInteger(i?.priceCents) &&
          Number.isInteger(i?.quantity) &&
          i.quantity > 0,
      )
      .map((i) => ({
        ...i,
        imageUrl: typeof i.imageUrl === 'string' ? i.imageUrl : '',
        quantity: clamp(i.quantity),
      }));
  } catch {
    return [];
  }
}
