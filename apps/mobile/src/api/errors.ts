import { onlineManager } from '@tanstack/react-query';
import { ApiError } from './client';

/** Mensaje para el usuario según el error (red, sesión, validación, servidor). */
export function errorMessage(err: unknown): string {
  if (!onlineManager.isOnline()) return 'Sin conexión. Revisa tu red e inténtalo de nuevo.';
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Tu sesión expiró. Vuelve a iniciar sesión.';
    if (err.status === 404) return 'No encontrado.';
    if (err.status === 429) return 'Demasiadas peticiones. Espera un momento.';
    if (err.status >= 500) return 'El servicio no está disponible. Inténtalo en unos segundos.';
    return err.message;
  }
  if (err instanceof TypeError) return 'No se pudo conectar con la tienda (¿cable o adb reverse?).';
  return err instanceof Error ? err.message : 'Error inesperado.';
}
