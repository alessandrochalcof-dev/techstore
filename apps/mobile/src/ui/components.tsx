import type { ReactNode, Ref } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { errorMessage } from '../api/errors';
import { login, useSession } from '../auth/session';
import { useOnline } from '../net/online';
import { statusLabel, type OrderStatus } from '../orders/orders';
import { colors, space } from './theme';

export function Button({
  title,
  onPress,
  variant = 'primary',
  disabled,
  loading,
  style,
  testID,
}: {
  title: string;
  testID?: string;
  onPress: () => void;
  variant?: 'primary' | 'outline' | 'dark';
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
}) {
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off }}
      disabled={off}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        styles[variant],
        (pressed || off) && styles.pressed,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={variant === 'outline' ? colors.primary : colors.white} />
      ) : (
        <Text style={[styles.buttonText, variant === 'outline' && styles.outlineText]}>
          {title}
        </Text>
      )}
    </Pressable>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={styles.card}>
      {title ? <Text style={styles.cardTitle}>{title}</Text> : null}
      {children}
    </View>
  );
}

export function LoadingState({ text }: { text: string }) {
  return (
    <View style={styles.center}>
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={styles.muted}>{text}</Text>
    </View>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <View style={styles.center}>
      <Text style={styles.errorText}>{errorMessage(error)}</Text>
      <Button title="Reintentar" variant="outline" onPress={onRetry} testID="retry" />
    </View>
  );
}

export function EmptyState({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <View style={styles.center}>
      <Text style={styles.muted}>{text}</Text>
      {action}
    </View>
  );
}

/** Aviso fijo arriba cuando el dispositivo no tiene red. */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <View style={styles.offline} accessibilityLiveRegion="polite">
      <Text style={styles.offlineText}>Sin conexión: se muestran los últimos datos cargados.</Text>
    </View>
  );
}

/** Pantallas que requieren sesión: login con Keycloak (navegador del sistema). */
export function SignInPrompt({ title, text }: { title: string; text: string }) {
  const { status, error } = useSession();
  if (status === 'loading') return <LoadingState text="Recuperando tu sesión…" />;
  return (
    <View style={styles.center}>
      <Text style={styles.title}>{title}</Text>
      <Text style={[styles.muted, styles.centerText]}>{text}</Text>
      <Button title="Iniciar sesión" onPress={() => void login()} testID="sign-in" />
      {error ? <Text style={styles.errorText}>No se pudo iniciar sesión: {error}</Text> : null}
    </View>
  );
}

export function StatusBadge({ status }: { status: OrderStatus }) {
  const c = colors.status[status];
  return (
    <View
      style={[styles.badge, { backgroundColor: c.bg }]}
      accessibilityLabel={`Estado: ${statusLabel[status]}`}
      testID={`order-status-${status}`}
    >
      {status === 'PENDING' ? <View style={[styles.dot, { backgroundColor: c.dot }]} /> : null}
      <Text style={[styles.badgeText, { color: c.fg }]}>{statusLabel[status]}</Text>
    </View>
  );
}

export function Field({
  label,
  error,
  ref,
  ...props
}: TextInputProps & { label: string; error?: string; ref?: Ref<TextInputInstance> }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        placeholderTextColor={colors.subtle}
        style={[styles.input, error ? styles.inputError : null]}
        {...props}
      />
      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
    </View>
  );
}

export const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    paddingHorizontal: space.lg,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: colors.primary },
  dark: { backgroundColor: colors.header },
  outline: { borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.white },
  pressed: { opacity: 0.6 },
  buttonText: { color: colors.white, fontSize: 16, fontWeight: '600' },
  outlineText: { color: colors.primary },
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    gap: space.sm,
  },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xl,
    gap: space.lg,
  },
  centerText: { textAlign: 'center' },
  title: { fontSize: 22, fontWeight: '700', color: colors.text, textAlign: 'center' },
  muted: { fontSize: 15, color: colors.muted },
  errorText: { color: colors.danger, textAlign: 'center', fontSize: 15 },
  offline: { backgroundColor: '#fef3c7', paddingVertical: space.sm, paddingHorizontal: space.lg },
  offlineText: { color: '#92400e', fontSize: 13, textAlign: 'center' },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  badgeText: { fontSize: 12, fontWeight: '700' },
  field: { gap: 4 },
  label: { fontSize: 14, fontWeight: '500', color: '#334155' },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: space.md,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.white,
  },
  inputError: { borderColor: colors.danger },
  fieldError: { fontSize: 12, color: colors.danger },
});
