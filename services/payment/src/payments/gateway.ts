import { PaymentTestTokens } from '@techstore/contracts';

/** Tokens de prueba que la pasarela simulada rechaza, con su motivo. */
export const DECLINED_TOKENS: Record<string, string> = {
  [PaymentTestTokens.Declined]: 'Tarjeta rechazada por el emisor',
  [PaymentTestTokens.InsufficientFunds]: 'Fondos insuficientes',
};

export type ChargeResult = { approved: true } | { approved: false; reason: string };

/**
 * Pasarela de pago SIMULADA (no hay cobro real): aprueba salvo que el importe supere el límite
 * configurado o el token sea uno de los de rechazo.
 */
export function simulateCharge(
  amountCents: number,
  token: string,
  maxAmountCents: number,
): ChargeResult {
  if (token in DECLINED_TOKENS) return { approved: false, reason: DECLINED_TOKENS[token] };
  if (amountCents > maxAmountCents) {
    return {
      approved: false,
      reason: `Importe ${amountCents} supera el límite de ${maxAmountCents} céntimos`,
    };
  }
  return { approved: true };
}
