import { CLIENT_PLATFORM_HEADER } from '@techstore/session';

const API_URL: string = __API_URL__;

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string;
  category: string;
  brand: string;
  priceCents: number;
  imageUrl: string;
  createdAt: string;
  updatedAt: string;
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
  page: number;
}

export const PAGE_SIZE = 12;

export class NotFoundError extends Error {}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    headers: { ...CLIENT_PLATFORM_HEADER, Accept: 'application/json' },
  });
  if (res.status === 404) throw new NotFoundError('Producto no encontrado');
  if (!res.ok) throw new Error(`El catálogo respondió ${res.status}`);
  return (await res.json()) as T;
}

/** Construye la query string del listado omitiendo filtros vacíos. */
export function productQuery({ q, category, page }: ProductFilters): string {
  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q.trim());
  if (category) params.set('category', category);
  params.set('page', String(Math.max(1, page)));
  params.set('pageSize', String(PAGE_SIZE));
  return params.toString();
}

export const catalogApi = {
  list: (f: ProductFilters) => get<ProductPage>(`/products?${productQuery(f)}`),
  categories: () => get<{ items: string[] }>('/products/categories').then((r) => r.items),
  get: (id: string) => get<Product>(`/products/${encodeURIComponent(id)}`),
};

const usd = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'USD' });
export const formatPrice = (cents: number) => usd.format(cents / 100);
