#!/usr/bin/env bash
# Observabilidad del clúster: targets de Prometheus, TLS de los scrapes, reglas, dashboards con
# datos tras una compra y /metrics cerrado desde fuera. Con `alert` como argumento, la prueba
# de alerta de punta a punta (escala un servicio a 0 y espera ServiceDown en alert-logger).
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need kubectl k3d node
require_cluster
[[ "$OBSERVABILITY" == true ]] || die "la observabilidad no está desplegada (overlay $OVERLAY; usa K8S_OBSERVABILITY=true)"

export E2E_KUBE_CONTEXT="$CTX" NODE_EXTRA_CA_CERTS=infra/certs/ca.crt
export E2E_PUBLIC_URL="$K8S_PUBLIC_URL" KEYCLOAK_PUBLIC_URL="$K8S_KEYCLOAK_URL"
export E2E_API_URL="$K8S_PUBLIC_URL/api" E2E_GRPC_ADDR="$PUBLIC_HOST:$HTTPS_PORT"
for key in CUSTOMER_EMAIL CUSTOMER_PASSWORD KEYCLOAK_TESTS_CLIENT_SECRET; do
  export "$key=$(secret_value techstore-identity keycloak-realm-secrets "$key")"
done

if [[ "${1:-}" == alert ]]; then
  log "alerta de punta a punta: ServiceDown → Alertmanager → alert-logger (unos 2 minutos)"
  node --test --test-timeout=600000 tests/e2e/k8s-alert.e2e.mjs || die "la prueba de alerta falló"
else
  log "Prometheus, reglas, dashboards y /metrics"
  node --test --test-timeout=600000 tests/e2e/k8s-monitoring.e2e.mjs || die "hay comprobaciones fallidas"
fi
log "observabilidad correcta"
