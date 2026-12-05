import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Text as MockText } from 'react-native';
import CartScreen from '../src/app/(tabs)/cart';
import CheckoutScreen from '../src/app/checkout';
import { useSession } from '../src/auth/session';
import { STORAGE_KEY } from '../src/cart/cart';
import { cartActions, useCart } from '../src/cart/store';

const mockRouter = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn() };
jest.mock('expo-router', () => ({
  get router() {
    return mockRouter;
  },
  Redirect: ({ href }: { href: string }) => <MockText>redirect:{href}</MockText>,
}));
const mockCreate = jest.fn();
jest.mock('../src/orders/api', () => ({
  ordersKeys: { all: ['orders'], detail: (id: string) => ['orders', id] },
  ordersApi: { create: (body: unknown) => mockCreate(body) },
}));
jest.mock('../src/auth/keycloak', () => ({}));

const item = { productId: 'p1', name: 'Mouse', priceCents: 2500, imageUrl: '', quantity: 1 };

const clients: QueryClient[] = [];
afterEach(() => clients.splice(0).forEach((c) => c.clear()));

async function renderWithQuery(ui: ReactElement) {
  // gcTime infinito: sin temporizadores de recolección que mantengan vivo el proceso de Jest.
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
  clients.push(client);
  return await render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  cartActions.clear();
  useCart.setState({ hydrated: true });
});

describe('Carrito', () => {
  it('vacío: invita a ir al catálogo', async () => {
    await render(<CartScreen />);
    expect(screen.getByText('Tu carrito está vacío.')).toBeOnTheScreen();
  });

  it('cambia cantidades, recalcula el total y lo guarda en AsyncStorage', async () => {
    cartActions.add(item);
    await render(<CartScreen />);
    await fireEvent.press(screen.getByTestId('cart-plus-p1'));
    expect(screen.getByTestId('cart-qty-p1')).toHaveTextContent('2');
    expect(screen.getByTestId('cart-total')).toHaveTextContent(/50[.,]00/);
    await waitFor(async () =>
      expect(JSON.parse((await AsyncStorage.getItem(STORAGE_KEY))!)[0].quantity).toBe(2),
    );
    await fireEvent.press(screen.getByTestId('cart-checkout'));
    expect(mockRouter.push).toHaveBeenCalledWith('/checkout');
  });

  it('restaura el carrito guardado al abrir la app', async () => {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify([{ ...item, quantity: 3 }]));
    useCart.setState({ items: [], hydrated: false });
    await cartActions.hydrate();
    expect(useCart.getState()).toMatchObject({
      hydrated: true,
      items: [{ productId: 'p1', quantity: 3 }],
    });
  });
});

describe('Checkout', () => {
  beforeEach(() => {
    useSession.setState({
      status: 'signedIn',
      user: { sub: 'u1', roles: ['customer'] },
      error: null,
    });
    cartActions.add(item);
  });

  it('sin sesión pide iniciar sesión y conserva el carrito', async () => {
    useSession.setState({ status: 'signedOut', user: null });
    await renderWithQuery(<CheckoutScreen />);
    expect(screen.getByText('Inicia sesión para pagar')).toBeOnTheScreen();
    expect(useCart.getState().items).toHaveLength(1);
  });

  it('valida los campos antes de enviar', async () => {
    await renderWithQuery(<CheckoutScreen />);
    await fireEvent.press(screen.getByTestId('checkout-submit'));
    expect(screen.getByText('Escribe tu nombre completo (mínimo 3 caracteres).')).toBeOnTheScreen();
    expect(screen.getByText('Debes aceptar las condiciones de compra.')).toBeOnTheScreen();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('crea el pedido, vacía el carrito y abre el detalle', async () => {
    mockCreate.mockResolvedValueOnce({ id: 'o1', status: 'PENDING', totalCents: 2500 });
    await renderWithQuery(<CheckoutScreen />);
    await fireEvent.changeText(screen.getByTestId('checkout-fullName'), 'Ana Pérez');
    await fireEvent.changeText(screen.getByTestId('checkout-line1'), 'Av. Universitaria 123');
    await fireEvent.changeText(screen.getByTestId('checkout-city'), 'Lima');
    await fireEvent.changeText(screen.getByTestId('checkout-phone'), '999888777');
    await fireEvent(screen.getByTestId('checkout-terms'), 'valueChange', true);
    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/order/o1'));
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [{ productId: 'p1', quantity: 1 }],
        paymentToken: 'tok_visa',
      }),
    );
    expect(useCart.getState().items).toEqual([]);
  });

  it('muestra el error de la API (p. ej. sesión caducada tras fallar la renovación)', async () => {
    const { ApiError } = jest.requireActual('../src/api/client');
    mockCreate.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'));
    await renderWithQuery(<CheckoutScreen />);
    await fireEvent.changeText(screen.getByTestId('checkout-fullName'), 'Ana Pérez');
    await fireEvent.changeText(screen.getByTestId('checkout-line1'), 'Av. Universitaria 123');
    await fireEvent.changeText(screen.getByTestId('checkout-city'), 'Lima');
    await fireEvent.changeText(screen.getByTestId('checkout-phone'), '999888777');
    await fireEvent(screen.getByTestId('checkout-terms'), 'valueChange', true);
    await fireEvent.press(screen.getByTestId('checkout-submit'));
    expect(await screen.findByText('Tu sesión expiró. Vuelve a iniciar sesión.')).toBeOnTheScreen();
    expect(useCart.getState().items).toHaveLength(1);
  });
});
