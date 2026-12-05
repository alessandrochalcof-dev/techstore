import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { restoreSession } from '../auth/session';
import { cartActions } from '../cart/store';
import { setupOnlineManager } from '../net/online';
import { OfflineBanner } from '../ui/components';
import { colors } from '../ui/theme';

setupOnlineManager();

export default function RootLayout() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: 1, staleTime: 30_000 },
          // Sin red las mutaciones fallan al momento (el usuario reintenta), no quedan en cola.
          mutations: { networkMode: 'always' },
        },
      }),
  );

  useEffect(() => {
    void restoreSession();
    void cartActions.hydrate();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <StatusBar style="light" />
      <OfflineBanner />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.header },
          headerTintColor: colors.white,
          contentStyle: { backgroundColor: colors.bg },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="product/[id]" options={{ title: 'Producto' }} />
        <Stack.Screen name="checkout" options={{ title: 'Checkout' }} />
        <Stack.Screen name="order/[id]" options={{ title: 'Pedido' }} />
        <Stack.Screen name="auth/callback" options={{ headerShown: false }} />
        <Stack.Screen name="auth/logout" options={{ headerShown: false }} />
      </Stack>
    </QueryClientProvider>
  );
}
