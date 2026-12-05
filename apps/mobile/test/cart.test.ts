import { MAX_QUANTITY, addItem, parseStored, setQuantity, summarize } from '../src/cart/cart';

const ps5 = { productId: 'p1', name: 'PS5', priceCents: 49999, imageUrl: '', quantity: 1 };

describe('carrito', () => {
  it('suma cantidades del mismo producto con tope de 20', () => {
    let items = addItem([], ps5);
    items = addItem(items, { ...ps5, quantity: 2 });
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(3);
    expect(addItem(items, { ...ps5, quantity: 50 })[0].quantity).toBe(MAX_QUANTITY);
  });

  it('cantidad 0 quita el producto y el resumen cuenta unidades y total', () => {
    const items = addItem(addItem([], ps5), {
      ...ps5,
      productId: 'p2',
      priceCents: 100,
      quantity: 2,
    });
    expect(summarize(items)).toEqual({ count: 3, totalCents: 50199 });
    expect(setQuantity(items, 'p1', 0).map((i) => i.productId)).toEqual(['p2']);
  });

  it('descarta datos guardados corruptos', () => {
    expect(parseStored('no-json')).toEqual([]);
    expect(parseStored(JSON.stringify([ps5, { productId: 1 }, { ...ps5, quantity: 0 }]))).toEqual([
      ps5,
    ]);
  });
});
