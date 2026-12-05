import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSession } from '../../auth/session';
import { formatDate, formatPrice } from '../../lib/format';
import { ordersApi, ordersKeys } from '../../orders/api';
import { LiveIndicator } from '../../orders/LiveIndicator';
import {
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  SignInPrompt,
  StatusBadge,
} from '../../ui/components';
import { colors, space } from '../../ui/theme';

export default function OrdersScreen() {
  const signedIn = useSession((s) => s.status === 'signedIn');
  const orders = useQuery({ queryKey: ordersKeys.all, queryFn: ordersApi.list, enabled: signedIn });

  if (!signedIn) {
    return <SignInPrompt title="Mis pedidos" text="Inicia sesión para ver tus pedidos." />;
  }

  return (
    <FlatList
      data={orders.data ?? []}
      keyExtractor={(o) => o.id}
      contentContainerStyle={styles.list}
      ListHeaderComponent={<LiveIndicator />}
      refreshControl={
        <RefreshControl
          refreshing={orders.isRefetching}
          onRefresh={() => void orders.refetch()}
          colors={[colors.primary]}
        />
      }
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push(`/order/${item.id}`)}
          style={({ pressed }) => [styles.card, pressed && { opacity: 0.85 }]}
        >
          <View style={styles.row}>
            <Text style={styles.id}>Pedido #{item.id.slice(0, 8)}</Text>
            <StatusBadge status={item.status} />
          </View>
          <Text style={styles.muted}>
            {formatDate(item.createdAt)} · {item.items.reduce((n, i) => n + i.quantity, 0)}{' '}
            artículos
          </Text>
          <Text style={styles.total}>{formatPrice(item.totalCents)}</Text>
        </Pressable>
      )}
      ListEmptyComponent={
        orders.isPending ? (
          <LoadingState text="Cargando pedidos…" />
        ) : orders.isError ? (
          <ErrorState error={orders.error} onRetry={() => void orders.refetch()} />
        ) : (
          <EmptyState
            text="Todavía no tienes pedidos."
            action={<Button title="Ir al catálogo" onPress={() => router.navigate('/catalog')} />}
          />
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, gap: space.md, flexGrow: 1 },
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: space.xs,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.sm,
  },
  id: { fontSize: 15, fontWeight: '600', color: colors.text, flexShrink: 1 },
  muted: { fontSize: 13, color: colors.muted },
  total: { fontSize: 16, fontWeight: '700', color: colors.text },
});
