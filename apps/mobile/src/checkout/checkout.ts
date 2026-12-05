/** Formulario de checkout: mismas reglas que la web y que el DTO de Order. */
export const PaymentOptions = [
  { token: 'tok_visa', label: 'Visa de prueba (aprobada)' },
  { token: 'tok_chargeDeclined', label: 'Tarjeta de prueba rechazada' },
  { token: 'tok_insufficientFunds', label: 'Tarjeta de prueba sin fondos' },
] as const;

export interface CheckoutForm {
  fullName: string;
  line1: string;
  city: string;
  phone: string;
  paymentToken: string;
  acceptTerms: boolean;
}

export type CheckoutErrors = Partial<Record<keyof CheckoutForm, string>>;

export const emptyCheckout: CheckoutForm = {
  fullName: '',
  line1: '',
  city: '',
  phone: '',
  paymentToken: 'tok_visa',
  acceptTerms: false,
};

export function validateCheckout(f: CheckoutForm): CheckoutErrors {
  const e: CheckoutErrors = {};
  const len = (s: string) => s.trim().length;
  if (len(f.fullName) < 3) e.fullName = 'Escribe tu nombre completo (mínimo 3 caracteres).';
  else if (len(f.fullName) > 120) e.fullName = 'Máximo 120 caracteres.';
  if (len(f.line1) < 5) e.line1 = 'Escribe la dirección de entrega (mínimo 5 caracteres).';
  else if (len(f.line1) > 200) e.line1 = 'Máximo 200 caracteres.';
  if (len(f.city) < 2) e.city = 'Indica la ciudad.';
  else if (len(f.city) > 80) e.city = 'Máximo 80 caracteres.';
  if (!/^\+?[0-9 ]{7,20}$/.test(f.phone.trim())) e.phone = 'Teléfono de 7 a 20 dígitos.';
  if (!PaymentOptions.some((p) => p.token === f.paymentToken)) {
    e.paymentToken = 'Elige un método de pago.';
  }
  if (!f.acceptTerms) e.acceptTerms = 'Debes aceptar las condiciones de compra.';
  return e;
}

/** Cuerpo de POST /api/orders. */
export function orderBody(items: { productId: string; quantity: number }[], f: CheckoutForm) {
  return {
    items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    paymentToken: f.paymentToken,
    shippingAddress: {
      fullName: f.fullName.trim(),
      line1: f.line1.trim(),
      city: f.city.trim(),
      phone: f.phone.trim(),
    },
  };
}
