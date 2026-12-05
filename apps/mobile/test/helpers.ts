/** JWT sin firma con los claims dados (la app solo lee el payload; la firma la validan Kong y los servicios). */
export function fakeJwt(claims: Record<string, unknown>): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'RS256' })}.${b64(claims)}.firma`;
}

export const nowSeconds = () => Math.floor(Date.now() / 1000);
