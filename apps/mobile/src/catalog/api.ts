import { api } from '../api';

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string;
  category: string;
  brand: string;
  priceCents: number;
  imageUrl: string;
}

export interface ProductPage {
  items: Product[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ProductFilters {
  q: string;
  category: string;
}

export const PAGE_SIZE = 12;

export const catalogKeys = {
  list: (f: ProductFilters) => ['products', f] as const,
  detail: (id: string) => ['product', id] as const,
  categories: ['categories'] as const,
};

/** Query string del listado: solo los filtros con valor. */
export function productsQuery(f: ProductFilters, page: number): string {
  // A mano: el URLSearchParams de React Native no implementa todos los métodos.
  const parts: [string, string][] = [
    ['page', String(page)],
    ['pageSize', String(PAGE_SIZE)],
  ];
  if (f.q.trim()) parts.push(['q', f.q.trim()]);
  if (f.category) parts.push(['category', f.category]);
  return parts.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

/** Siguiente página para el scroll infinito (undefined = no hay más). */
export const nextPage = (last: ProductPage) =>
  last.page < last.totalPages ? last.page + 1 : undefined;

// Lectura pública: Kong no exige token en GET /api/products.
export const catalogApi = {
  list: (f: ProductFilters, page: number) =>
    api.request<ProductPage>(`/products?${productsQuery(f, page)}`, { auth: false }),
  get: (id: string) => api.request<Product>(`/products/${encodeURIComponent(id)}`, { auth: false }),
  categories: () =>
    api.request<{ items: string[] }>('/products/categories', { auth: false }).then((r) => r.items),
};
