import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ApiError, api } from '../../api';
import { logout, useSession } from '../../auth/session';
import { SignInPrompt } from '../../ui/components';

interface UserInfo {
  sub: string;
  email?: string;
  preferred_username?: string;
}

/** Estado HTTP de una llamada (para mostrar 200 / 401 en la pantalla). */
const statusOf = (err: unknown) => (err instanceof ApiError ? err.status : null);

/**
 * Mi perfil: el usuario y sus roles (del access token) y la comprobación de la API por el WAF:
 * GET /api/auth/me con Bearer (200) y sin token (401).
 */
export default function ProfileScreen() {
  const { status, user } = useSession();
  const queryClient = useQueryClient();
  const me = useQuery({
    queryKey: ['auth', 'me', user?.sub],
    queryFn: () => api.request<UserInfo>('/auth/me'),
    enabled: status === 'signedIn',
  });
  const anonymous = useMutation({
    mutationFn: () => api.request<unknown>('/auth/me', { auth: false }),
  });

  if (status !== 'signedIn') {
    return (
      <SignInPrompt
        title="Bienvenido a TechStore"
        text="Inicia sesión con tu cuenta de TechStore o con Google en la página segura de Keycloak."
      />
    );
  }
  if (!user) return null;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.card}>
        <Text style={styles.name}>{user.name ?? user.username ?? user.email}</Text>
        {user.email ? <Text style={styles.text}>{user.email}</Text> : null}
        <Text style={styles.label}>Roles</Text>
        <View style={styles.roles}>
          {user.roles.length ? (
            user.roles.map((r) => (
              <Text key={r} style={styles.role}>
                {r}
              </Text>
            ))
          ) : (
            <Text style={styles.text}>Sin roles de la tienda</Text>
          )}
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.label}>API (WAF → Kong) · plataforma {api.platform}</Text>
        <Text style={styles.text}>
          Con token:{' '}
          {me.isPending
            ? 'consultando…'
            : me.isSuccess
              ? `200 OK (${me.data.email ?? me.data.preferred_username ?? me.data.sub})`
              : `error ${statusOf(me.error) ?? (me.error as Error).message}`}
        </Text>
        <Text style={styles.text}>
          Sin token:{' '}
          {anonymous.isIdle
            ? '—'
            : anonymous.isPending
              ? 'consultando…'
              : anonymous.isSuccess
                ? '200 (inesperado)'
                : `${statusOf(anonymous.error) ?? (anonymous.error as Error).message}${statusOf(anonymous.error) === 401 ? ' Unauthorized (esperado)' : ''}`}
        </Text>
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
          onPress={() => anonymous.mutate()}
        >
          <Text style={styles.secondaryText}>Probar llamada sin token</Text>
        </Pressable>
      </View>

      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        onPress={() => {
          // Los pedidos en caché son del usuario que sale.
          queryClient.removeQueries({ queryKey: ['orders'] });
          void logout();
        }}
      >
        <Text style={styles.buttonText}>Cerrar sesión</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 20, gap: 16 },
  card: {
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 16,
    gap: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  name: { fontSize: 22, fontWeight: '700', color: '#0f172a' },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#64748b',
    textTransform: 'uppercase',
    marginTop: 4,
  },
  text: { fontSize: 15, color: '#334155' },
  roles: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  role: {
    backgroundColor: '#e0e7ff',
    color: '#3730a3',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    fontWeight: '600',
  },
  button: {
    backgroundColor: '#0f172a',
    paddingVertical: 14,
    borderRadius: 8,
    alignItems: 'center',
  },
  secondary: {
    borderColor: '#4f46e5',
    borderWidth: 1,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  secondaryText: { color: '#4f46e5', fontWeight: '600' },
  pressed: { opacity: 0.8 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});
