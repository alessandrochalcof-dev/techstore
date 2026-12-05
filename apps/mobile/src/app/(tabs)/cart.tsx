import { Image } from 'expo-image';
import { router } from 'expo-router';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { summarize } from '../../cart/cart';
import { cartActions, useCart } from '../../cart/store';
import { formatPrice } from '../../lib/format';
import { Button, EmptyState, LoadingState } from '../../ui/components';
import { colors, space } from '../../ui/theme';

/** Carrito persistente (AsyncStorage): cantidades, total e ir a pagar. */
export default function CartScreen() {
  const { items, hydrated } = useCart();
  const { count, totalCents } = summarize(items);

  if (!hydrated) return <LoadingState text="Cargando carrito…" />;
  if (items.length === 0) {
    return (
      <EmptyState
        text="Tu carrito está vacío."
        action={<Button title="Ir al catálogo" onPress={() => router.navigate('/catalog')} />}
      />
    );
  }

  return (
    <View style={styles.flex}>
      <FlatList
        data={items}
        keyExtractor={(i) => i.productId}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Image source={item.imageUrl} style={styles.image} contentFit="cover" />
            <View style={styles.flex}>
              <Text style={styles.name} numberOfLines={2}>
                {item.name}
              </Text>
              <Text style={styles.muted}>{formatPrice(item.priceCents)} c/u</Text>
              <View style={styles.qtyRow}>
                <Button
                  title="−"
                  variant="outline"
                  style={styles.qtyBtn}
                  onPress={() => cartActions.setQuantity(item.productId, item.quantity - 1)}
                  testID={`cart-minus-${item.productId}`}
                />
                <Text style={styles.qty} testID={`cart-qty-${item.productId}`}>
                  {item.quantity}
                </Text>
                <Button
                  title="+"
                  variant="outline"
                  style={styles.qtyBtn}
                  onPress={() => cartActions.setQuantity(item.productId, item.quantity + 1)}
                  testID={`cart-plus-${item.productId}`}
                />
                <Text style={styles.subtotal}>{formatPrice(item.priceCents * item.quantity)}</Text>
              </View>
            </View>
          </View>
        )}
      />
      <View style={styles.footer}>
        <View style={styles.totalRow}>
          <Text style={styles.muted}>
            Total ({count} {count === 1 ? 'producto' : 'productos'}) · Envío gratis
          </Text>
          <Text style={styles.total} testID="cart-total">
            {formatPrice(totalCents)}
          </Text>
        </View>
        <Button
          title="Ir a pagar"
          onPress={() => router.push('/checkout')}
          testID="cart-checkout"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: space.lg, gap: space.md },
  row: {
    flexDirection: 'row',
    gap: space.md,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
  },
  image: { width: 72, height: 72, borderRadius: 8, backgroundColor: colors.border },
  name: { fontSize: 15, fontWeight: '600', color: colors.text },
  muted: { fontSize: 13, color: colors.muted, flexShrink: 1 },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.sm },
  qtyBtn: { minHeight: 40, width: 40, paddingHorizontal: 0 },
  qty: { fontSize: 16, fontWeight: '700', minWidth: 24, textAlign: 'center', color: colors.text },
  subtotal: { marginLeft: 'auto', fontWeight: '700', color: colors.text },
  footer: {
    padding: space.lg,
    gap: space.md,
    borderTopWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.sm,
  },
  total: { fontSize: 20, fontWeight: '700', color: colors.text },
});
