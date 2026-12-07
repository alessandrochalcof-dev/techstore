#!/usr/bin/env bash
# Comprueba la entrada del clúster desde este equipo, como un navegador: Ingress (Traefik) →
# WAF → Kong y Keycloak. Las credenciales se leen de los Secrets y pasan a las pruebas por
# variables de entorno, sin imprimirse.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need kubectl k3d node
require_cluster
FAILED=0
ok() { log "OK    $1"; }
fail() { log "FALLO $1"; FAILED=1; }

log "configuración de TLS entre saltos"
for pair in techstore-edge/waf techstore-identity/keycloak; do
  ns=${pair%%/*} name=${pair##*/}
  spec="$(k -n "$ns" get serverstransport "$name" -o 'jsonpath={.spec.insecureSkipVerify}|{.spec.serverName}|{.spec.rootCAs[0].configMap}')"
  [[ "$spec" == "|$name|techstore-ca" ]] && ok "Traefik → $name: valida el certificado con la CA y el nombre '$name'" ||
    fail "ServersTransport $pair inesperado: $spec"
done
if k -n kube-system get deployment traefik -o 'jsonpath={.spec.template.spec.containers[0].args}' | grep -qi insecureskipverify; then
  fail "Traefik arranca con insecureSkipVerify"
else
  ok "Traefik no desactiva la verificación TLS de los backends"
fi
[[ "$(k -n techstore-edge get deployment waf -o 'jsonpath={.spec.template.spec.containers[0].env[?(@.name=="MODSEC_RULE_ENGINE")].value}')" == On ]] &&
  ok "WAF en modo bloqueo (MODSEC_RULE_ENGINE=On)" || fail "el WAF no está en modo bloqueo"
not_ready="$(k get certificate -A -o 'jsonpath={range .items[?(@.status.conditions[0].status!="True")]}{.metadata.name} {end}')"
total="$(k get certificate -A --no-headers | wc -l)"
[[ -z "$not_ready" ]] && ok "$total certificados emitidos por cert-manager" || fail "certificados sin emitir: $not_ready"

export NODE_EXTRA_CA_CERTS=infra/certs/ca.crt
export E2E_PUBLIC_URL="$K8S_PUBLIC_URL" KEYCLOAK_PUBLIC_URL="$K8S_KEYCLOAK_URL"
if [[ "$HTTP_PORT" == 80 ]]; then export E2E_HTTP_URL="http://$PUBLIC_HOST"; else export E2E_HTTP_URL="http://$PUBLIC_HOST:$HTTP_PORT"; fi
CUSTOMER_EMAIL="$(secret_value techstore-identity keycloak-realm-secrets CUSTOMER_EMAIL)"
CUSTOMER_PASSWORD="$(secret_value techstore-identity keycloak-realm-secrets CUSTOMER_PASSWORD)"
KEYCLOAK_TESTS_CLIENT_SECRET="$(secret_value techstore-identity keycloak-realm-secrets KEYCLOAK_TESTS_CLIENT_SECRET)"
export CUSTOMER_EMAIL CUSTOMER_PASSWORD KEYCLOAK_TESTS_CLIENT_SECRET

log "pruebas desde este equipo contra $K8S_PUBLIC_URL y $K8S_KEYCLOAK_URL"
node --test --test-concurrency=1 --test-timeout=120000 tests/e2e/k8s-edge.e2e.mjs || FAILED=1

[[ "$FAILED" -eq 0 ]] || die "hay comprobaciones fallidas"
log "entrada del clúster correcta"
