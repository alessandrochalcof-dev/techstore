import { Card } from 'shell/ui';
import { Link } from 'react-router-dom';
import { formatPrice, type Product } from '../api/catalog';
import { useBasePath } from '../basePath';
import { AddToCartButton } from './AddToCartButton';

export function ProductCard({ product }: { product: Product }) {
  const base = useBasePath();
  return (
    <Card
      className="flex h-full flex-col transition-shadow hover:shadow-md"
      data-testid="product-card"
    >
      <Link to={`${base}/${product.id}`} className="block flex-1" data-testid="product-link">
        <img
          src={product.imageUrl}
          alt={product.name}
          loading="lazy"
          className="mb-3 aspect-[4/3] w-full rounded-md bg-slate-100 object-cover"
        />
        <p className="text-xs uppercase tracking-wide text-slate-500">
          {product.brand} · {product.category}
        </p>
        <h3 className="mt-1 line-clamp-2 font-semibold text-slate-900">{product.name}</h3>
        <p className="mt-2 text-lg font-bold text-indigo-700">{formatPrice(product.priceCents)}</p>
      </Link>
      <div className="mt-4">
        <AddToCartButton product={product} />
      </div>
    </Card>
  );
}
