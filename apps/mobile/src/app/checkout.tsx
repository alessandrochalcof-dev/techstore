import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Redirect, router } from 'expo-router';
import { useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  type TextInputInstance,
} from 'react-native';
import { errorMessage } from '../api/errors';
import { useSession } from '../auth/session';
import { summarize } from '../cart/cart';
import { cartActions, useCart } from '../cart/store';
import {
  PaymentOptions,
  emptyCheckout,
  orderBody,
  validateCheckout,
  type CheckoutErrors,
  type CheckoutForm,
} from '../checkout/checkout';
import { formatPrice } from '../lib/format';
import { ordersApi, ordersKeys } from '../orders/api';
import { Button, Card, Field, SignInPrompt } from '../ui/components';
import { colors, space } from '../ui/theme';

export default function CheckoutScreen() {
  const items = useCart((s) => s.items);
  const signedIn = useSession((s) => s.status === 'signedIn');
  const queryClient = useQueryClient();
  const [form, setForm] = useState<CheckoutForm>(emptyCheckout);
  const [errors, setErrors] = useState<CheckoutErrors>({});
  const [submitted, setSubmitted] = useState(false);
  const placed = useRef(false);
  const refs = {
    line1: useRef<TextInputInstance>(null),
    city: useRef<TextInputInstance>(null),
    phone: useRef<TextInputInstance>(null),
  };

  const placeOrder = useMutation({
    mutationFn: (f: CheckoutForm) => ordersApi.create(orderBody(items, f)),
    onSuccess: (order) => {
      placed.current = true;
      queryClient.setQueryData(ordersKeys.detail(order.id), order);
      void queryClient.invalidateQueries({ queryKey: ordersKeys.all, exact: true });
      cartActions.clear();
      router.replace(`/order/${order.id}`);
    },
  });

  if (!signedIn) {
    return (
      <SignInPrompt
        title="Inicia sesión para pagar"
        text="Tu carrito se conserva mientras inicias sesión."
      />
    );
  }
  if (items.length === 0 && !placed.current) return <Redirect href="/cart" />;

  const update = <K extends keyof CheckoutForm>(key: K, value: CheckoutForm[K]) => {
    const next = { ...form, [key]: value };
    setForm(next);
    if (submitted) setErrors(validateCheckout(next));
  };

  const submit = () => {
    setSubmitted(true);
    const found = validateCheckout(form);
    setErrors(found);
    if (Object.keys(found).length === 0) placeOrder.mutate(form);
  };

  const { count, totalCents } = summarize(items);

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 100 : 0}
    >
      <ScrollView
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <Card title="Datos de entrega y pago">
          <Field
            label="Nombre completo"
            autoComplete="name"
            textContentType="name"
            returnKeyType="next"
            value={form.fullName}
            error={errors.fullName}
            onChangeText={(v) => update('fullName', v)}
            testID="checkout-fullName"
            onSubmitEditing={() => refs.line1.current?.focus()}
          />
          <Field
            ref={refs.line1}
            label="Dirección"
            autoComplete="street-address"
            returnKeyType="next"
            value={form.line1}
            error={errors.line1}
            onChangeText={(v) => update('line1', v)}
            testID="checkout-line1"
            onSubmitEditing={() => refs.city.current?.focus()}
          />
          <Field
            ref={refs.city}
            label="Ciudad"
            autoComplete="postal-address-locality"
            returnKeyType="next"
            value={form.city}
            error={errors.city}
            onChangeText={(v) => update('city', v)}
            testID="checkout-city"
            onSubmitEditing={() => refs.phone.current?.focus()}
          />
          <Field
            ref={refs.phone}
            label="Teléfono"
            keyboardType="phone-pad"
            autoComplete="tel"
            value={form.phone}
            error={errors.phone}
            onChangeText={(v) => update('phone', v)}
            testID="checkout-phone"
          />
          <Text style={styles.label}>Método de pago (simulado)</Text>
          {PaymentOptions.map((p) => (
            <Pressable
              key={p.token}
              accessibilityRole="radio"
              accessibilityState={{ checked: form.paymentToken === p.token }}
              onPress={() => update('paymentToken', p.token)}
              testID={`checkout-pay-${p.token}`}
              style={styles.radioRow}
            >
              <View style={[styles.radio, form.paymentToken === p.token && styles.radioOn]} />
              <Text style={styles.text}>{p.label}</Text>
            </Pressable>
          ))}
          <View style={styles.radioRow}>
            <Switch
              value={form.acceptTerms}
              onValueChange={(v) => update('acceptTerms', v)}
              accessibilityLabel="Acepto las condiciones de compra"
              testID="checkout-terms"
              trackColor={{ true: colors.primary }}
            />
            <Text style={[styles.text, styles.flex]}>Acepto las condiciones de compra</Text>
          </View>
          {errors.acceptTerms ? <Text style={styles.error}>{errors.acceptTerms}</Text> : null}
        </Card>

        <Card title="Resumen">
          {items.map((i) => (
            <View key={i.productId} style={styles.summaryRow}>
              <Text style={[styles.text, styles.flex]} numberOfLines={1}>
                {i.quantity} × {i.name}
              </Text>
              <Text style={styles.text}>{formatPrice(i.priceCents * i.quantity)}</Text>
            </View>
          ))}
          <View style={styles.summaryRow}>
            <Text style={styles.text}>Envío</Text>
            <Text style={styles.text}>Gratis</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.total}>Total ({count})</Text>
            <Text style={styles.total}>{formatPrice(totalCents)}</Text>
          </View>
        </Card>

        {placeOrder.isError ? (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {errorMessage(placeOrder.error)}
          </Text>
        ) : null}
        <Button
          title={`Pagar ${formatPrice(totalCents)}`}
          loading={placeOrder.isPending}
          onPress={submit}
          testID="checkout-submit"
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { padding: space.lg, gap: space.lg, paddingBottom: space.xl * 2 },
  label: { fontSize: 14, fontWeight: '500', color: '#334155', marginTop: space.sm },
  text: { fontSize: 15, color: colors.text },
  radioRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: colors.subtle },
  radioOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', gap: space.sm },
  total: { fontSize: 17, fontWeight: '700', color: colors.text },
  error: { color: colors.danger, fontSize: 14 },
});
