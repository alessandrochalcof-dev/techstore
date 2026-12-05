import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import {
  STORAGE_KEY,
  addItem,
  parseStored,
  setQuantity,
  type CartItem,
  type NewCartItem,
} from './cart';

interface CartState {
  items: CartItem[];
  hydrated: boolean;
}

/**
 * Carrito persistente en AsyncStorage: no contiene secretos (los tokens van en SecureStore).
 * Se carga al abrir la app y se guarda en cada cambio.
 */
export const useCart = create<CartState>(() => ({ items: [], hydrated: false }));

function commit(items: CartItem[]) {
  useCart.setState({ items });
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(items)).catch(() => undefined);
}

export const cartActions = {
  async hydrate() {
    const raw = await AsyncStorage.getItem(STORAGE_KEY).catch(() => null);
    // Lo añadido antes de terminar la carga se conserva encima de lo guardado.
    const pending = useCart.getState().items;
    const merged = pending.reduce((acc, i) => addItem(acc, i), parseStored(raw));
    useCart.setState({ items: merged, hydrated: true });
    if (pending.length) commit(merged);
  },
  add: (item: NewCartItem) => commit(addItem(useCart.getState().items, item)),
  setQuantity: (productId: string, quantity: number) =>
    commit(setQuantity(useCart.getState().items, productId, quantity)),
  clear: () => commit([]),
};
