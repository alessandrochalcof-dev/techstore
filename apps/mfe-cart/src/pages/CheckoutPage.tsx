import { ApiError, BrowserEvents, apiRequest, emit, useSession } from '@techstore/session';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Button, Card, Input } from 'shell/ui';
import { useBasePath } from '../basePath';
import {
  PaymentOptions,
  emptyCheckout,
  validateCheckout,
  type CheckoutErrors,
  type CheckoutForm,
} from '../checkout';
import { OrderSummary } from '../components/OrderSummary';
import { cartStore, useCart } from '../store';

interface CreatedOrder {
  id: string;
  status: string;
  totalCents: number;
}

export function CheckoutPage() {
  const items = useCart();
  const base = useBasePath();
  const navigate = useNavigate();
  const loggedIn = useSession((s) => s.status === 'authenticated');
  const [form, setForm] = useState<CheckoutForm>(emptyCheckout);
  const [errors, setErrors] = useState<CheckoutErrors>({});
  const [submitted, setSubmitted] = useState(false);
  // Evita que el <Navigate> de carrito vacío compita con la navegación al pedido creado.
  const placed = useRef(false);

  const placeOrder = useMutation({
    mutationFn: (f: CheckoutForm) =>
      apiRequest<CreatedOrder>('/orders', {
        body: {
          items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
          paymentToken: f.paymentToken,
          shippingAddress: {
            fullName: f.fullName.trim(),
            line1: f.line1.trim(),
            city: f.city.trim(),
            phone: f.phone.trim(),
          },
        },
      }),
    onSuccess: (order) => {
      placed.current = true;
      navigate(`/orders/${order.id}`);
      cartStore.clear('checkout');
      emit(BrowserEvents.OrderCreated, { orderId: order.id, totalCents: order.totalCents });
    },
  });

  if (!loggedIn) {
    return (
      <Card title="Inicia sesión para pagar" className="mx-auto max-w-md">
        <p className="text-sm text-slate-600">Tu carrito se conserva mientras inicias sesión.</p>
        <Link to="/login" state={{ from: `${base}/checkout` }}>
          <Button className="mt-4">Iniciar sesión</Button>
        </Link>
      </Card>
    );
  }
  if (items.length === 0 && !placed.current) return <Navigate to={base} replace />;

  const update = <K extends keyof CheckoutForm>(key: K, value: CheckoutForm[K]) => {
    const next = { ...form, [key]: value };
    setForm(next);
    if (submitted) setErrors(validateCheckout(next));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    const found = validateCheckout(form);
    setErrors(found);
    if (Object.keys(found).length === 0) placeOrder.mutate(form);
  };

  const apiError =
    placeOrder.error instanceof ApiError && placeOrder.error.status === 401
      ? 'Tu sesión expiró. Vuelve a iniciar sesión.'
      : placeOrder.error?.message;

  return (
    <section className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">Checkout</h1>
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card title="Datos de entrega y pago">
          <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Input
                label="Nombre completo"
                autoComplete="name"
                value={form.fullName}
                error={errors.fullName}
                onChange={(e) => update('fullName', e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <Input
                label="Dirección"
                autoComplete="street-address"
                value={form.line1}
                error={errors.line1}
                onChange={(e) => update('line1', e.target.value)}
              />
            </div>
            <Input
              label="Ciudad"
              autoComplete="address-level2"
              value={form.city}
              error={errors.city}
              onChange={(e) => update('city', e.target.value)}
            />
            <Input
              label="Teléfono"
              type="tel"
              autoComplete="tel"
              value={form.phone}
              error={errors.phone}
              onChange={(e) => update('phone', e.target.value)}
            />
            <fieldset className="sm:col-span-2">
              <legend className="text-sm font-medium text-slate-700">
                Método de pago (simulado)
              </legend>
              <div className="mt-2 space-y-2">
                {PaymentOptions.map((p) => (
                  <label key={p.token} className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="paymentToken"
                      value={p.token}
                      checked={form.paymentToken === p.token}
                      onChange={() => update('paymentToken', p.token)}
                    />
                    {p.label}
                  </label>
                ))}
              </div>
              {errors.paymentToken && (
                <p className="mt-1 text-xs text-red-600">{errors.paymentToken}</p>
              )}
            </fieldset>
            <div className="sm:col-span-2">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.acceptTerms}
                  onChange={(e) => update('acceptTerms', e.target.checked)}
                />
                Acepto las condiciones de compra
              </label>
              {errors.acceptTerms && (
                <p className="mt-1 text-xs text-red-600">{errors.acceptTerms}</p>
              )}
            </div>
            {apiError && (
              <p
                role="alert"
                className="rounded-md bg-red-50 p-3 text-sm text-red-700 sm:col-span-2"
              >
                No se pudo crear el pedido: {apiError}
              </p>
            )}
            <div className="sm:col-span-2">
              <Button type="submit" loading={placeOrder.isPending} className="w-full sm:w-auto">
                Confirmar compra
              </Button>
            </div>
          </form>
        </Card>
        <OrderSummary items={items} />
      </div>
    </section>
  );
}
