import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Input } from 'shell/ui';
import { catalogApi } from '../api/catalog';
import { Pagination } from '../components/Pagination';
import { ProductCard } from '../components/ProductCard';
import { useDebounced } from '../useDebounced';

export function ProductListPage() {
  // Los filtros viven en la URL: se pueden compartir y sobreviven a recargar la página.
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const category = params.get('category') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);

  const [search, setSearch] = useState(q);
  const debouncedSearch = useDebounced(search, 300);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (debouncedSearch !== q) update({ q: debouncedSearch, page: '' });
    // Solo reacciona al texto ya estabilizado (q y update cambian en cada render).
  }, [debouncedSearch]);

  const categories = useQuery({
    queryKey: ['catalog', 'categories'],
    queryFn: catalogApi.categories,
    staleTime: 5 * 60_000,
  });
  const products = useQuery({
    queryKey: ['catalog', 'products', { q, category, page }],
    queryFn: () => catalogApi.list({ q, category, page }),
    placeholderData: keepPreviousData,
  });

  return (
    <section className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">Catálogo</h1>
      <div className="grid gap-4 sm:grid-cols-[1fr_220px]">
        <Input
          label="Buscar"
          type="search"
          placeholder="Nombre, marca o SKU…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor="category" className="text-sm font-medium text-slate-700">
            Categoría
          </label>
          <select
            id="category"
            value={category}
            onChange={(e) => update({ category: e.target.value, page: '' })}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="">Todas</option>
            {categories.data?.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>

      {products.isPending && <p className="text-sm text-slate-500">Cargando productos…</p>}
      {products.isError && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
          No se pudo cargar el catálogo: {products.error.message}
        </p>
      )}
      {products.data && (
        <>
          <p className="text-sm text-slate-600" data-testid="results-count">
            {products.data.total} producto{products.data.total === 1 ? '' : 's'}
          </p>
          {products.data.items.length === 0 ? (
            <p className="text-slate-600">No hay productos que coincidan con la búsqueda.</p>
          ) : (
            <div
              className={`grid gap-4 sm:grid-cols-2 lg:grid-cols-3 ${products.isPlaceholderData ? 'opacity-60' : ''}`}
            >
              {products.data.items.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </div>
          )}
          <Pagination
            page={products.data.page}
            totalPages={products.data.totalPages}
            onChange={(p) => update({ page: String(p) })}
          />
        </>
      )}
    </section>
  );
}
