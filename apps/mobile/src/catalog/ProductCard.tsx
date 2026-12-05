import { Image } from 'expo-image';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { cartActions } from '../cart/store';
import { formatPrice } from '../lib/format';
import { Button } from '../ui/components';
import { colors, space } from '../ui/theme';
import type { Product } from './api';

export function ProductCard({ product }: { product: Product }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${product.name}, ${formatPrice(product.priceCents)}`}
      onPress={() => router.push(`/product/${product.id}`)}
      testID={`product-${product.sku}`}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}
    >
      <Image
        source={product.imageUrl}
        style={styles.image}
        contentFit="cover"
        transition={150}
        accessibilityIgnoresInvertColors
      />
      <View style={styles.body}>
        <Text style={styles.brand}>{product.brand}</Text>
        <Text style={styles.name} numberOfLines={2}>
          {product.name}
        </Text>
        <View style={styles.row}>
          <Text style={styles.price}>{formatPrice(product.priceCents)}</Text>
          <Button
            title="Agregar"
            style={styles.add}
            testID={`add-${product.sku}`}
            onPress={() => cartActions.add({ ...product, productId: product.id, quantity: 1 })}
          />
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  image: { width: 110, minHeight: 110, backgroundColor: colors.border },
  body: { flex: 1, padding: space.md, gap: 4 },
  brand: { fontSize: 12, color: colors.subtle, textTransform: 'uppercase' },
  name: { fontSize: 15, fontWeight: '600', color: colors.text },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 'auto',
    gap: space.sm,
  },
  price: { fontSize: 16, fontWeight: '700', color: colors.text, flexShrink: 1 },
  add: { minHeight: 40, paddingHorizontal: space.md },
});
