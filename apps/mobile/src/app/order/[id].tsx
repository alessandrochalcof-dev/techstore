import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError } from '../../api';
import { useSession } from '../../auth/session';
import { formatDate, formatPrice } from '../../lib/format';
import { ordersApi, ordersKeys } from '../../orders/api';
import { LiveIndicator } from '../../orders/LiveIndicator';
import { humanizeReason } from '../../orders/orders';
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  SignInPrompt,
  StatusBadge,
} from '../../ui/components';
import { colors, space } from '../../ui/theme';

/** Detalle del pedido: el estado cambia en vivo por SSE (PENDING → CONFIRMED / CANCELLED). */
export default function OrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const signedIn = useSession((s) => s.status === 'signedIn');
  const order = useQuery({
    queryKey: ordersKeys.detail(id),
    queryFn: () => ordersApi.get(id),
    enabled: signedIn,
  });

  if (!signedIn) return <SignInPrompt title="Pedido" text="Inicia sesión para ver este pedido." />;
  if (order.isPending) return <LoadingState text="Cargando pedido…" />;
  if (order.isError) {
    if (order.error instanceof ApiError && order.error.status === 404) {
      return <EmptyState text="Este pedido no existe o no es tuyo." />;
    }
    return <ErrorState error={order.error} onRetry={() => void order.refetch()} />;
  }
  const o = order.data;

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl refreshing={order.isRefetching} onRefresh={() => void order.refetch()} />
      }
    >
      <View style={styles.row}>
        <Text style={styles.title}>Pedido #{o.id.slice(0, 8)}</Text>
        <StatusBadge status={o.status} />
      </View>
      <LiveIndicator />
      <Text style={styles.muted}>Creado el {formatDate(o.createdAt)}</Text>
      {o.status === 'PENDING' ? (
        <Text style={styles.muted}>Procesando stock y pago… se actualiza solo.</Text>
      ) : null}
      {o.status === 'CANCELLED' && o.cancelReason ? (
        <View style={styles.cancel}>
          <Text style={styles.cancelText}>Motivo: {humanizeReason(o.cancelReason, o.items)}</Text>
        </View>
      ) : null}

      <Card title="Productos">
        {o.items.map((i) => (
          <View key={i.productId} style={styles.row}>
            <Text style={[styles.text, styles.flex]}>
              {i.quantity} × {i.productName}
            </Text>
            <Text style={styles.text}>{formatPrice(i.unitPriceCents * i.quantity)}</Text>
          </View>
        ))}
        <View style={styles.row}>
          <Text style={styles.total}>Total</Text>
          <Text style={styles.total}>{formatPrice(o.totalCents)}</Text>
        </View>
      </Card>

      <Card title="Entrega">
        {o.shippingAddress ? (
          <>
            <Text style={styles.text}>{o.shippingAddress.fullName}</Text>
            <Text style={styles.muted}>
              {o.shippingAddress.line1}, {o.shippingAddress.city}
            </Text>
            <Text style={styles.muted}>{o.shippingAddress.phone}</Text>
          </>
        ) : (
          <Text style={styles.muted}>Sin dirección registrada.</Text>
        )}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: space.lg, gap: space.md },
  flex: { flex: 1 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.sm,
  },
  title: { fontSize: 20, fontWeight: '700', color: colors.text, flexShrink: 1 },
  text: { fontSize: 15, color: colors.text },
  muted: { fontSize: 14, color: colors.muted },
  total: { fontSize: 17, fontWeight: '700', color: colors.text },
  cancel: { backgroundColor: '#fee2e2', borderRadius: 8, padding: space.md },
  cancelText: { color: '#991b1b', fontSize: 14 },
});
