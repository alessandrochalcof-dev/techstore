import { Redirect } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { login, useSession } from '../auth/session';

/** Inicio: sin sesión muestra el login (Keycloak en el navegador del sistema). */
export default function LoginScreen() {
  const { status, error } = useSession();

  if (status === 'loading') {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" />
      </View>
    );
  }
  if (status === 'signedIn') return <Redirect href="/profile" />;

  return (
    <View style={styles.center}>
      <Text style={styles.title}>Bienvenido a TechStore</Text>
      <Text style={styles.text}>
        Inicia sesión con tu cuenta de TechStore o con Google en la página segura de Keycloak.
      </Text>
      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        onPress={() => void login()}
      >
        <Text style={styles.buttonText}>Iniciar sesión</Text>
      </Pressable>
      {error ? <Text style={styles.error}>No se pudo iniciar sesión: {error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 },
  title: { fontSize: 24, fontWeight: '700', color: '#0f172a' },
  text: { fontSize: 16, color: '#334155', textAlign: 'center' },
  button: {
    backgroundColor: '#4f46e5',
    paddingVertical: 14,
    paddingHorizontal: 32,
    borderRadius: 8,
  },
  pressed: { opacity: 0.8 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  error: { color: '#b91c1c', textAlign: 'center' },
});
