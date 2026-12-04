import { describe, expect, it } from 'vitest';
import { MAX_QUANTITY, addItem, parseStored, setQuantity, summarize } from '../src/cart';
import { emptyCheckout, validateCheckout } from '../src/checkout';

const mouse = { productId: 'p1', name: 'Mouse', priceCents: 2500, imageUrl: '', quantity: 1 };

describe('carrito', () => {
  it('suma unidades del mismo producto y respeta el máximo del DTO', () => {
    let items = addItem([], mouse);
    items = addItem(items, { ...mouse, quantity: 2 });
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(3);
    items = addItem(items, { ...mouse, quantity: 50 });
    expect(items[0].quantity).toBe(MAX_QUANTITY);
  });

  it('cantidad 0 elimina la línea; el resumen cuenta unidades y total', () => {
    const items = addItem(addItem([], mouse), {
      ...mouse,
      productId: 'p2',
      priceCents: 1000,
      quantity: 2,
    });
    expect(summarize(items)).toEqual({ count: 3, totalCents: 4500 });
    expect(setQuantity(items, 'p1', 0).map((i) => i.productId)).toEqual(['p2']);
  });

  it('ignora datos guardados corruptos', () => {
    expect(parseStored('no-json')).toEqual([]);
    expect(
      parseStored(JSON.stringify([mouse, { productId: 1 }, { ...mouse, quantity: 0 }])),
    ).toEqual([mouse]);
  });
});

describe('validación del checkout', () => {
  it('marca todos los campos obligatorios', () => {
    expect(Object.keys(validateCheckout(emptyCheckout)).sort()).toEqual(
      ['acceptTerms', 'city', 'fullName', 'line1', 'phone'].sort(),
    );
  });

  it('acepta un formulario válido', () => {
    expect(
      validateCheckout({
        fullName: 'Ana Pérez',
        line1: 'Av. Túpac Amaru 210',
        city: 'Lima',
        phone: '+51 987 654 321',
        paymentToken: 'tok_visa',
        acceptTerms: true,
      }),
    ).toEqual({});
  });

  it('rechaza teléfonos y tokens inválidos', () => {
    const errors = validateCheckout({ ...emptyCheckout, phone: '12ab', paymentToken: 'tok_x' });
    expect(errors.phone).toBeDefined();
    expect(errors.paymentToken).toBeDefined();
  });
});
