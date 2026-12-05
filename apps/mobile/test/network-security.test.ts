// El config plugin nunca debe desactivar la verificación de certificados ni confiar en la CA
// de usuario fuera de las builds de debug.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DEBUG_XML, RELEASE_XML } = require('../plugins/with-android-network-security');

describe('network_security_config', () => {
  it('release: solo CA del sistema y sin tráfico en claro', () => {
    expect(RELEASE_XML).toContain('cleartextTrafficPermitted="false"');
    expect(RELEASE_XML).toContain('<certificates src="system" />');
    expect(RELEASE_XML).not.toContain('src="user"');
    expect(RELEASE_XML).not.toContain('debug-overrides');
  });

  it('debug: la CA de usuario solo dentro de debug-overrides y HTTP solo hacia localhost', () => {
    const overrides = /<debug-overrides>([\s\S]*)<\/debug-overrides>/.exec(DEBUG_XML)?.[1] ?? '';
    expect(overrides).toContain('<certificates src="user" />');
    expect(DEBUG_XML.replace(overrides, '')).not.toContain('src="user"');
    const cleartext =
      /<domain-config cleartextTrafficPermitted="true">([\s\S]*?)<\/domain-config>/.exec(
        DEBUG_XML,
      )?.[1];
    expect(cleartext?.match(/<domain[^>]*>([^<]+)<\/domain>/g)).toEqual([
      '<domain includeSubdomains="false">localhost</domain>',
      '<domain includeSubdomains="false">127.0.0.1</domain>',
    ]);
  });

  it('nunca desactiva la verificación (sin overridePins ni trust-all)', () => {
    for (const xml of [DEBUG_XML, RELEASE_XML]) {
      expect(xml).not.toMatch(/overridePins="true"|pin-set/);
    }
  });
});
