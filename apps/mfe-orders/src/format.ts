const usd = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'USD' });
export const formatPrice = (cents: number) => usd.format(cents / 100);
