import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { catalogApi, catalogKeys } from '../../catalog/api';
import { MAX_QUANTITY } from '../../cart/cart';
import { cartActions } from '../../cart/store';
import { ApiError } from '../../api';
import { formatPrice } from '../../lib/format';
import { Button, EmptyState, ErrorState, LoadingState } from '../../ui/components';
import { colors, space } from '../../ui/theme';

export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const product = useQuery({ queryKey: catalogKeys.detail(id), queryFn: () => catalogApi.get(id) });

  if (product.isPending) return <LoadingState text="Cargando producto…" />;
  if (product.isError) {
    if (product.error instanceof ApiError && product.error.status === 404) {
      return <EmptyState text="Este producto no existe." />;
    }
    return <ErrorState error={product.error} onRetry={() => void product.refetch()} />;
  }
  const p = product.data;

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl
          refreshing={product.isRefetching}
          onRefresh={() => void product.refetch()}
        />
      }
    >
      <Stack.Screen options={{ title: p.name }} />
      <Image source={p.imageUrl} style={styles.image} contentFit="cover" />
      <Text style={styles.brand}>
        {p.brand} · {p.category} · SKU {p.sku}
      </Text>
      <Text style={styles.name}>{p.name}</Text>
      <Text style={styles.price}>{formatPrice(p.priceCents)}</Text>
      {p.description ? <Text style={styles.description}>{p.description}</Text> : null}

      <View style={styles.qtyRow}>
        <Text style={styles.label}>Cantidad</Text>
        <Button
          title="−"
          variant="outline"
          style={styles.qtyBtn}
          disabled={quantity <= 1}
          onPress={() => setQuantity((q) => q - 1)}
        />
        <Text style={styles.qty} accessibilityLabel={`Cantidad ${quantity}`}>
          {quantity}
        </Text>
        <Button
          title="+"
          variant="outline"
          style={styles.qtyBtn}
          disabled={quantity >= MAX_QUANTITY}
          onPress={() => setQuantity((q) => q + 1)}
          testID="product-qty-plus"
        />
      </View>
      <Button
        title="Agregar al carrito"
        testID="product-add"
        onPress={() => {
          cartActions.add({ ...p, productId: p.id, quantity });
          setAdded(true);
        }}
      />
      {added ? (
        <Button
          title="Ver carrito"
          variant="outline"
          onPress={() => router.navigate('/cart')}
          testID="product-view-cart"
        />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: space.lg, gap: space.md },
  image: { width: '100%', aspectRatio: 3 / 2, borderRadius: 12, backgroundColor: colors.border },
  brand: { fontSize: 13, color: colors.subtle, textTransform: 'uppercase' },
  name: { fontSize: 22, fontWeight: '700', color: colors.text },
  price: { fontSize: 22, fontWeight: '700', color: colors.primary },
  description: { fontSize: 15, color: colors.muted, lineHeight: 22 },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  label: { fontSize: 15, color: colors.muted, flex: 1 },
  qtyBtn: { minHeight: 44, width: 44, paddingHorizontal: 0 },
  qty: { fontSize: 18, fontWeight: '700', minWidth: 28, textAlign: 'center', color: colors.text },
});
