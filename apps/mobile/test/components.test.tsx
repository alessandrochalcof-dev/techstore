import { fireEvent, render, screen } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { ApiError } from '../src/api/client';
import { ProductCard } from '../src/catalog/ProductCard';
import { cartActions, useCart } from '../src/cart/store';
import { formatPrice } from '../src/lib/format';
import { statusLabel } from '../src/orders/orders';
import { EmptyState, ErrorState, StatusBadge } from '../src/ui/components';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (p: string) => mockPush(p) } }));

const product = {
  id: 'p1',
  sku: 'GAM-SNY-PS5-SLIM',
  name: 'PlayStation 5 Slim',
  description: '',
  category: 'gaming',
  brand: 'Sony',
  priceCents: 49999,
  imageUrl: 'https://placehold.co/600x400',
};

describe('formateo y estados del pedido', () => {
  it('precios en USD como la web y etiquetas en español', async () => {
    expect(formatPrice(49999)).toMatch(/499[.,]99/);
    expect(statusLabel).toEqual({
      PENDING: 'Pendiente',
      CONFIRMED: 'Confirmado',
      CANCELLED: 'Cancelado',
    });
  });

  it.each(['PENDING', 'CONFIRMED', 'CANCELLED'] as const)('StatusBadge %s', async (status) => {
    await render(<StatusBadge status={status} />);
    expect(screen.getByTestId(`order-status-${status}`)).toBeOnTheScreen();
    expect(screen.getByText(statusLabel[status])).toBeOnTheScreen();
  });
});

describe('estados de pantalla', () => {
  it('ErrorState explica la sesión caducada y reintenta', async () => {
    const onRetry = jest.fn();
    await render(<ErrorState error={new ApiError(401, 'Unauthorized')} onRetry={onRetry} />);
    expect(screen.getByText('Tu sesión expiró. Vuelve a iniciar sesión.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('ErrorState sin red pide revisar la conexión', async () => {
    onlineManager.setOnline(false);
    await render(
      <ErrorState error={new TypeError('Network request failed')} onRetry={jest.fn()} />,
    );
    expect(screen.getByText(/Sin conexión/)).toBeOnTheScreen();
    onlineManager.setOnline(true);
  });

  it('EmptyState muestra el texto', async () => {
    await render(<EmptyState text="Tu carrito está vacío." />);
    expect(screen.getByText('Tu carrito está vacío.')).toBeOnTheScreen();
  });
});

describe('ProductCard', () => {
  beforeEach(() => cartActions.clear());

  it('muestra nombre y precio, agrega al carrito y abre el detalle', async () => {
    await render(<ProductCard product={product} />);
    expect(screen.getByText('PlayStation 5 Slim')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('add-GAM-SNY-PS5-SLIM'));
    await fireEvent.press(screen.getByTestId('add-GAM-SNY-PS5-SLIM'));
    expect(useCart.getState().items).toEqual([
      expect.objectContaining({ productId: 'p1', quantity: 2, priceCents: 49999 }),
    ]);
    await fireEvent.press(screen.getByTestId('product-GAM-SNY-PS5-SLIM'));
    expect(mockPush).toHaveBeenCalledWith('/product/p1');
  });
});
