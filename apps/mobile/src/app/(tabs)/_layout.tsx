import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import type { ColorValue } from 'react-native';
import { summarize } from '../../cart/cart';
import { useCart } from '../../cart/store';
import { useOrderStream } from '../../orders/useOrderStream';
import { colors } from '../../ui/theme';

type IconName = ComponentProps<typeof Ionicons>['name'];
const icon =
  (name: IconName) =>
  ({ color, size }: { color: ColorValue; size: number }) => (
    <Ionicons name={name} color={color as string} size={size} />
  );

export default function TabsLayout() {
  // Un único stream SSE para toda la app (lista, detalle y avisos de estado).
  useOrderStream();
  const count = useCart((s) => summarize(s.items).count);

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colors.header },
        headerTintColor: colors.white,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.subtle,
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen
        name="catalog"
        options={{
          tabBarButtonTestID: 'tab-catalog',
          title: 'Catálogo',
          tabBarIcon: icon('grid-outline'),
        }}
      />
      <Tabs.Screen
        name="cart"
        options={{
          tabBarButtonTestID: 'tab-cart',
          title: 'Carrito',
          tabBarIcon: icon('cart-outline'),
          tabBarBadge: count > 0 ? count : undefined,
        }}
      />
      <Tabs.Screen
        name="orders"
        options={{
          tabBarButtonTestID: 'tab-orders',
          title: 'Mis pedidos',
          tabBarIcon: icon('receipt-outline'),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          tabBarButtonTestID: 'tab-profile',
          title: 'Mi perfil',
          tabBarIcon: icon('person-outline'),
        }}
      />
    </Tabs>
  );
}
