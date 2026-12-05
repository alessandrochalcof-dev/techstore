import { emptyCheckout, orderBody, validateCheckout } from '../src/checkout/checkout';

const valid = {
  ...emptyCheckout,
  fullName: 'Ana Pérez',
  line1: 'Av. Universitaria 123',
  city: 'Lima',
  phone: '+51 999 888 777',
  acceptTerms: true,
};

describe('checkout', () => {
  it('formulario válido sin errores; vacío con todos los mensajes', () => {
    expect(validateCheckout(valid)).toEqual({});
    expect(Object.keys(validateCheckout(emptyCheckout)).sort()).toEqual(
      ['acceptTerms', 'city', 'fullName', 'line1', 'phone'].sort(),
    );
  });

  it('arma el cuerpo de POST /api/orders recortando espacios', () => {
    const body = orderBody([{ productId: 'p1', quantity: 2 }], { ...valid, city: '  Lima ' });
    expect(body).toEqual({
      items: [{ productId: 'p1', quantity: 2 }],
      paymentToken: 'tok_visa',
      shippingAddress: {
        fullName: 'Ana Pérez',
        line1: 'Av. Universitaria 123',
        city: 'Lima',
        phone: '+51 999 888 777',
      },
    });
  });
});
