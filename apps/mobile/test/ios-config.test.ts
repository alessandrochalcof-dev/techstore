// Configuración de iOS: ATS nunca se desactiva, el esquema del redirect OIDC está registrado y la
// app llega al WAF sin adb reverse cuando corre en el simulador.
import app from '../app.json';
import { clientPlatform } from '../src/api/platform';
import { defaultApiUrl, REDIRECT_URI } from '../src/config/env';

describe('iOS', () => {
  const ios = app.expo.ios;

  it('ATS activo: sin cargas arbitrarias; solo red local (Metro en desarrollo)', () => {
    expect(ios.infoPlist.NSAppTransportSecurity).toEqual({
      NSAllowsArbitraryLoads: false,
      NSAllowsLocalNetworking: true,
    });
  });

  it('el esquema del redirect de Keycloak coincide con app.json', () => {
    expect(REDIRECT_URI.startsWith(`${app.expo.scheme}://`)).toBe(true);
    expect(ios.bundleIdentifier).toBe(app.expo.android.package);
  });

  it('no pide permisos que la app no usa (Face ID de secure-store)', () => {
    expect(app.expo.plugins).toContainEqual(['expo-secure-store', { faceIDPermission: false }]);
  });

  it('API por defecto: WAF directo en el simulador, puerto de adb reverse en Android', () => {
    expect(defaultApiUrl('ios')).toBe('https://localhost/api');
    expect(defaultApiUrl('android')).toBe('https://localhost:8443/api');
  });

  it('las peticiones se etiquetan como ios', () => {
    expect(clientPlatform('ios')).toBe('ios');
  });
});
