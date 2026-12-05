// Config plugin: network_security_config.xml para Android.
//
// - Release (src/main): solo las CA del sistema y nada en claro. Es lo que se publicaría.
// - Debug (src/debug, mismo nombre de recurso: Gradle usa este en las builds de debug):
//   <debug-overrides> confía además en los certificados de USUARIO, donde se instala la CA local
//   de desarrollo (infra/certs/ca.crt) para que la app valide https://localhost (WAF y Keycloak
//   por adb reverse). También permite HTTP en claro solo hacia localhost, que es por donde el
//   dev client descarga el bundle de Metro (:8081).
//
// Nunca se desactiva la verificación de certificados: la CA de usuario solo se añade como ancla
// de confianza, y debug-overrides no tiene efecto en una build que no sea debuggable.
const fs = require('node:fs');
const path = require('node:path');
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const RESOURCE = 'network_security_config';

const RELEASE_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generado por plugins/with-android-network-security.js: no editar a mano. -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
</network-security-config>
`;

const DEBUG_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generado por plugins/with-android-network-security.js: no editar a mano. Solo builds debug. -->
<network-security-config>
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors>
            <certificates src="system" />
        </trust-anchors>
    </base-config>
    <!-- Metro (bundle de desarrollo) por adb reverse: http://localhost:8081 -->
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">localhost</domain>
        <domain includeSubdomains="false">127.0.0.1</domain>
    </domain-config>
    <!-- CA local de desarrollo instalada como certificado de usuario en el celular. -->
    <debug-overrides>
        <trust-anchors>
            <certificates src="system" />
            <certificates src="user" />
        </trust-anchors>
    </debug-overrides>
</network-security-config>
`;

function writeXml(projectRoot, sourceSet, xml) {
  const dir = path.join(projectRoot, 'android', 'app', 'src', sourceSet, 'res', 'xml');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${RESOURCE}.xml`), xml);
}

module.exports = function withAndroidNetworkSecurity(config) {
  config = withDangerousMod(config, [
    'android',
    (cfg) => {
      writeXml(
        cfg.modRequest.platformProjectRoot.replace(/[\\/]android$/, ''),
        'main',
        RELEASE_XML,
      );
      writeXml(cfg.modRequest.platformProjectRoot.replace(/[\\/]android$/, ''), 'debug', DEBUG_XML);
      return cfg;
    },
  ]);
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0];
    if (!app) throw new Error('AndroidManifest sin <application>');
    app.$['android:networkSecurityConfig'] = `@xml/${RESOURCE}`;
    return cfg;
  });
};

module.exports.RELEASE_XML = RELEASE_XML;
module.exports.DEBUG_XML = DEBUG_XML;
