/** Valores de la cabecera X-Client-Platform (lista cerrada que validan los servicios). */
export type MobilePlatform = 'android' | 'ios' | 'unknown';

export function clientPlatform(os: string): MobilePlatform {
  return os === 'android' || os === 'ios' ? os : 'unknown';
}
