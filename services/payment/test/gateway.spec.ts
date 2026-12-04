import { DECLINED_TOKENS, simulateCharge } from '../src/payments/gateway';

describe('pasarela de pago simulada', () => {
  const limit = 500000;

  it('aprueba con tok_visa dentro del límite (incluido el propio límite)', () => {
    expect(simulateCharge(1999, 'tok_visa', limit)).toEqual({ approved: true });
    expect(simulateCharge(limit, 'tok_visa', limit)).toEqual({ approved: true });
  });

  it('rechaza si el importe supera el límite configurable', () => {
    const r = simulateCharge(limit + 1, 'tok_visa', limit);
    expect(r.approved).toBe(false);
    expect(simulateCharge(limit + 1, 'tok_visa', limit + 1).approved).toBe(true);
  });

  it.each(Object.keys(DECLINED_TOKENS))('rechaza el token de prueba %s', (token) => {
    expect(simulateCharge(100, token, limit)).toEqual({
      approved: false,
      reason: DECLINED_TOKENS[token],
    });
  });
});
