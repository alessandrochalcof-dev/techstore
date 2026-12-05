const usd = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'USD' });

/** Mismo formato de precios que la web (USD, locale es-PE). */
export const formatPrice = (cents: number) => usd.format(cents / 100);

const dateTime = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'short' });
export const formatDate = (iso: string) => dateTime.format(new Date(iso));
