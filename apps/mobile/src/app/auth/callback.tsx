import { router } from 'expo-router';
import { useEffect } from 'react';
import { LoadingState } from '../../ui/components';

/**
 * Destino del deep link techstore://auth/callback. expo-auth-session ya procesó el resultado: se vuelve
 * a la pantalla desde la que se abrió el navegador (p. ej. el checkout), o al catálogo.
 */
export default function AuthCallback() {
  useEffect(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/catalog');
  }, []);
  return <LoadingState text="Volviendo a TechStore…" />;
}
