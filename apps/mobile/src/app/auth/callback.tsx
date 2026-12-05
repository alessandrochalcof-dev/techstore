import { Redirect } from 'expo-router';

/**
 * Destino del deep link techstore://auth/callback. El navegador del sistema vuelve a la app con esta
 * URL; expo-auth-session ya procesa el resultado, así que la ruta solo regresa al inicio.
 */
export default function AuthCallback() {
  return <Redirect href="/" />;
}
