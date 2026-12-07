#!/usr/bin/env bash
# Pruebas contra el clúster, desde este equipo y por la entrada pública (Traefik → WAF → Kong):
#   1. humo: estado y endurecimiento de los pods, entrada, saga por la API, réplicas de Order e
#      Inventory (competing consumers e idempotencia) y la app móvil (mismas peticiones);
#   2. E2E de Playwright en el navegador: login, compra CONFIRMED en vivo, stock insuficiente →
#      CANCELLED y caída de cada microfrontend. K8S_E2E_RUNS lo repite (por defecto 1 vez).
# Las credenciales se leen de los Secrets y pasan por variables de entorno, sin imprimirse.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need kubectl k3d node pnpm
require_cluster
RUNS="${K8S_E2E_RUNS:-1}"
FAILED=0
ok() { log "OK    $1"; }
fail() { log "FALLO $1"; FAILED=1; }

log "estado del clúster"
APPS=(catalog inventory order payment notification shell mfe-catalog mfe-cart mfe-orders kong)
for name in "${APPS[@]}"; do
  want="$(k -n techstore-apps get deployment "$name" -o 'jsonpath={.spec.replicas}')"
  have="$(k -n techstore-apps get deployment "$name" -o 'jsonpath={.status.readyReplicas}')"
  [[ "$want" -ge 1 && "${have:-0}" == "$want" ]] || fail "deployment/$name: ${have:-0}/$want réplicas listas"
done
[[ "$FAILED" -eq 0 ]] && ok "${#APPS[@]} Deployments de techstore-apps con todas sus réplicas listas"

if [[ "$OVERLAY" == dev ]]; then
  for pair in techstore-apps/catalog techstore-apps/order techstore-apps/shell techstore-apps/kong techstore-edge/waf; do
    ns=${pair%%/*} name=${pair##*/}
    nodes="$(k -n "$ns" get pods -l "app.kubernetes.io/name=$name" --field-selector=status.phase=Running -o 'jsonpath={range .items[*]}{.spec.nodeName}{"\n"}{end}' | sort -u | wc -l)"
    replicas="$(k -n "$ns" get deployment "$name" -o 'jsonpath={.spec.replicas}')"
    [[ "$replicas" -ge 2 && "$nodes" -ge 2 ]] && ok "$name: $replicas réplicas en $nodes nodos" ||
      fail "$name: $replicas réplicas en $nodes nodos (se esperaban ≥ 2 réplicas en nodos distintos)"
  done
fi

# Endurecimiento: se comprueba en los pods en ejecución, no en los manifiestos.
weak="$(k -n techstore-apps get pods --field-selector=status.phase=Running -o 'jsonpath={range .items[*]}{.metadata.name}|{.spec.securityContext.runAsNonRoot}|{.spec.securityContext.seccompProfile.type}|{range .spec.containers[*]}{.securityContext.readOnlyRootFilesystem},{.securityContext.allowPrivilegeEscalation},{.securityContext.capabilities.drop[0]},{.image};{end}{"\n"}{end}' |
  grep -vE '^[^|]+\|true\|RuntimeDefault\|(true,false,ALL,[^;:]+:[^;]+;)+$' || true)"
[[ -z "$weak" ]] && ok "pods de techstore-apps: sin root, raíz de solo lectura, sin capacidades, seccomp RuntimeDefault" ||
  fail "pods sin el endurecimiento completo: $(cut -d'|' -f1 <<<"$weak" | tr '\n' ' ')"
if k -n techstore-apps get pods -o 'jsonpath={range .items[*]}{range .spec.containers[*]}{.image}{"\n"}{end}{end}' | grep -qE '(:latest$|^[^:]+$|0\.0\.0-unset)'; then
  fail "hay imágenes sin versión fija"
else
  ok "todas las imágenes llevan versión fija"
fi
pdbs="$(k get pdb -A --no-headers | wc -l)"
[[ "$pdbs" -ge 11 ]] && ok "$pdbs PodDisruptionBudgets" || fail "faltan PodDisruptionBudgets ($pdbs)"

# Certificados públicos (no las llaves) que verá el navegador de Playwright: los fija por SPKI.
certs_dir=deploy/k8s/.build/certs
mkdir -p "$certs_dir"
secret_value techstore-edge edge-tls 'tls\.crt' >"$certs_dir/edge.crt"
secret_value techstore-identity keycloak-tls 'tls\.crt' >"$certs_dir/keycloak.crt"

export E2E_STACK=k8s E2E_KUBE_CONTEXT="$CTX" E2E_PROMETHEUS_URL=off
export E2E_BROWSER_CERTS="$certs_dir/edge.crt,$certs_dir/keycloak.crt"
export NODE_EXTRA_CA_CERTS=infra/certs/ca.crt
export E2E_PUBLIC_URL="$K8S_PUBLIC_URL" KEYCLOAK_PUBLIC_URL="$K8S_KEYCLOAK_URL"
export E2E_API_URL="$K8S_PUBLIC_URL/api" E2E_GRPC_ADDR="$PUBLIC_HOST:$HTTPS_PORT" E2E_SHELL_URL="$K8S_PUBLIC_URL"
export E2E_MFE_CATALOG_URL="$K8S_PUBLIC_URL/mfe/catalog" E2E_MFE_CART_URL="$K8S_PUBLIC_URL/mfe/cart"
export E2E_MFE_ORDERS_URL="$K8S_PUBLIC_URL/mfe/orders"
if [[ "$HTTP_PORT" == 80 ]]; then export E2E_HTTP_URL="http://$PUBLIC_HOST"; else export E2E_HTTP_URL="http://$PUBLIC_HOST:$HTTP_PORT"; fi
for key in CUSTOMER_EMAIL CUSTOMER_PASSWORD ADMIN_EMAIL ADMIN_PASSWORD KEYCLOAK_TESTS_CLIENT_SECRET; do
  export "$key=$(secret_value techstore-identity keycloak-realm-secrets "$key")"
done

run() { # run <descripción> <ficheros de prueba…>
  local what=$1
  shift
  log "$what"
  node --test --test-concurrency=1 --test-timeout=300000 "${@/#/tests/e2e/}" || { fail "$what"; return 0; }
}

run "humo: entrada (redirección, cabeceras, login PKCE, 401 y 403 del WAF)" k8s-edge.e2e.mjs
run "humo: saga por la API (CONFIRMED, CANCELLED y SSE)" saga.e2e.mjs
run "humo: Order e Inventory con varias réplicas" k8s-replicas.e2e.mjs
run "humo: app móvil (login PKCE techstore-mobile, compra y cancelación en vivo)" mobile-auth.e2e.mjs mobile-shop.e2e.mjs
for ((i = 1; i <= RUNS; i++)); do
  run "Playwright $i/$RUNS: Shell, catálogo, compra en vivo y caída de microfrontends" frontend.e2e.mjs shop.e2e.mjs
done

[[ "$FAILED" -eq 0 ]] || die "hay pruebas fallidas"
log "todas las pruebas pasaron contra $K8S_PUBLIC_URL"
