import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserEvents, emit, on } from '../src/events';

// Entorno node: un EventTarget hace de window.
vi.stubGlobal('window', new EventTarget());
vi.stubGlobal(
  'CustomEvent',
  class<T> extends Event {
    readonly detail: T;
    constructor(type: string, init: { detail: T }) {
      super(type);
      this.detail = init.detail;
    }
  },
);

describe('eventos del navegador entre MFEs', () => {
  afterEach(() => vi.clearAllMocks());

  it('entrega el detail al suscriptor y deja de hacerlo tras cancelar', () => {
    const handler = vi.fn();
    const off = on(BrowserEvents.CartUpdated, handler);
    emit(BrowserEvents.CartUpdated, { count: 3, totalCents: 900 });
    off();
    emit(BrowserEvents.CartUpdated, { count: 4, totalCents: 1200 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ count: 3, totalCents: 900 });
  });

  it('usa los nombres acordados', () => {
    expect(Object.values(BrowserEvents)).toEqual([
      'cart:item-added',
      'cart:updated',
      'cart:cleared',
      'order:created',
    ]);
  });
});
