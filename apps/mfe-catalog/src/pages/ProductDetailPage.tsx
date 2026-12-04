import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Card } from 'shell/ui';
import { NotFoundError, catalogApi, formatPrice } from '../api/catalog';
import { useBasePath } from '../basePath';
import { AddToCartButton } from '../components/AddToCartButton';
import { useState } from 'react';

export function ProductDetailPage() {
  const { id = '' } = useParams();
  const base = useBasePath();
  const [quantity, setQuantity] = useState(1);
  const product = useQuery({
    queryKey: ['catalog', 'product', id],
    queryFn: () => catalogApi.get(id),
    retry: (count, err) => !(err instanceof NotFoundError) && count < 1,
  });

  return (
    <section className="space-y-4">
      <Link to={base} className="text-sm text-indigo-600 hover:underline">
        ← Volver al catálogo
      </Link>
      {product.isPending && <p className="text-sm text-slate-500">Cargando producto…</p>}
      {product.isError && (
        <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
          {product.error.message}
        </p>
      )}
      {product.data && (
        <Card>
          <div className="grid gap-6 md:grid-cols-2">
            <img
              src={product.data.imageUrl}
              alt={product.data.name}
              className="aspect-[4/3] w-full rounded-md bg-slate-100 object-cover"
            />
            <div className="space-y-3">
              <p className="text-xs uppercase tracking-wide text-slate-500">
                {product.data.brand} · {product.data.category}
              </p>
              <h1 className="text-2xl font-bold text-slate-900" data-testid="product-name">
                {product.data.name}
              </h1>
              <p className="text-3xl font-bold text-indigo-700">
                {formatPrice(product.data.priceCents)}
              </p>
              <p className="whitespace-pre-line text-slate-700">{product.data.description}</p>
              <p className="text-xs text-slate-500">SKU: {product.data.sku}</p>
              <div className="flex max-w-sm items-end gap-3">
                <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
                  Cantidad
                  <select
                    value={quantity}
                    onChange={(e) => setQuantity(Number(e.target.value))}
                    className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                    data-testid="detail-quantity"
                  >
                    {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex-1">
                  <AddToCartButton product={product.data} quantity={quantity} />
                </div>
              </div>
            </div>
          </div>
        </Card>
      )}
    </section>
  );
}
