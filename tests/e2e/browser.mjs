// Chromium para las e2e: confía SOLO en los certificados del WAF y de Keycloak de la CA local,
// fijando su clave pública (SPKI) en vez de ignorar errores TLS en general.
import { X509Certificate, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// En Compose son los de infra/certs; en el clúster (make k8s-test) los emite cert-manager y la
// lista de ficheros PEM llega en E2E_BROWSER_CERTS (separados por comas).
const CERTS = process.env.E2E_BROWSER_CERTS
  ? process.env.E2E_BROWSER_CERTS.split(',')
  : ['waf', 'keycloak'].map((name) =>
      fileURLToPath(new URL(`../../infra/certs/${name}/tls.crt`, import.meta.url)),
    );

function spkiHash(file) {
  const cert = new X509Certificate(readFileSync(file));
  const ca = new X509Certificate(
    readFileSync(fileURLToPath(new URL('../../infra/certs/ca.crt', import.meta.url))),
  );
  if (!cert.verify(ca.publicKey)) throw new Error(`${file} no está firmado por la CA local`);
  const der = cert.publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('base64');
}

export function launchBrowser() {
  return chromium.launch({
    args: [`--ignore-certificate-errors-spki-list=${CERTS.map(spkiHash).join(',')}`],
  });
}
