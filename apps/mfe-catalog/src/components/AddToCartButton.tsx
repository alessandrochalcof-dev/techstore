import { Button } from 'shell/ui';
import type { Product } from '../api/catalog';
import { useAddToCart } from '../useAddToCart';

export function AddToCartButton({
  product,
  quantity = 1,
}: {
  product: Product;
  quantity?: number;
}) {
  const { state, add } = useAddToCart();
  return (
    <div className="space-y-1">
      <Button
        className="w-full"
        variant={state === 'added' ? 'secondary' : 'primary'}
        onClick={() => add(product, quantity)}
        data-testid="add-to-cart"
      >
        {state === 'added' ? 'Añadido ✓' : 'Añadir al carrito'}
      </Button>
      {state === 'unavailable' && (
        <p role="alert" className="text-xs text-red-600">
          El carrito no está disponible ahora mismo.
        </p>
      )}
    </div>
  );
}
