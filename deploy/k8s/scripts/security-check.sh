#!/usr/bin/env bash
# Seguridad dentro del clúster, comprobada sobre el estado real:
#   1. auditoría (security-audit.mjs): Pod Security, usuario de los contenedores, tags de las
#      imágenes, default-deny y permisos de las ServiceAccounts;
#   2. NetworkPolicies desde dentro, con pods temporales que intentan conectarse;
#   3. Pod Security en acción: el API server rechaza un pod que corre como root;
#   4. Secrets: ninguno en el repositorio ni en los logs de los pods.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need kubectl k3d node git
require_cluster
FAILED=0
ok() { log "OK    $1"; }
fail() { log "FALLO $1"; FAILED=1; }

cleanup() {
  k delete -f deploy/k8s/tests/security/probes.yaml --ignore-not-found --wait=false >/dev/null 2>&1 || true
}
trap cleanup EXIT

log "auditoría del estado del clúster"
KUBE_CONTEXT="$CTX" node deploy/k8s/scripts/security-audit.mjs || FAILED=1

for pair in techstore-apps:order techstore-apps:kong techstore-data:postgres techstore-edge:waf; do
  ns=${pair%%:*} sa=${pair##*:}
  for what in "get secrets" "list pods" "create pods" "get configmaps"; do
    # shellcheck disable=SC2086
    if k auth can-i $what -n "$ns" --as="system:serviceaccount:$ns:$sa" >/dev/null 2>&1; then
      fail "la ServiceAccount $ns/$sa puede '$what'"
    fi
  done
done
[[ "$FAILED" -eq 0 ]] && ok "las ServiceAccounts de las aplicaciones no pueden leer Secrets ni tocar pods (kubectl auth can-i)"
if k auth can-i get secrets -n techstore-apps --as=system:serviceaccount:techstore-apps:kong-config >/dev/null 2>&1; then
  fail "kong-config puede leer Secrets"
else
  ok "kong-config (la única con Role) tampoco puede leer Secrets"
fi

log "NetworkPolicies desde dentro: pods temporales"
cleanup
k wait --for=delete namespace/security-probe --timeout=120s >/dev/null 2>&1 || true
k apply -f deploy/k8s/tests/security/probes.yaml >/dev/null
for pair in techstore-apps/security-probe techstore-data/security-probe-allowed security-probe/security-probe; do
  k -n "${pair%%/*}" wait --for=condition=Ready "pod/${pair##*/}" --timeout=180s >/dev/null
done

connects() { k -n "$1" exec "$2" -- nc -z -w 3 "$3" "$4" >/dev/null 2>&1; }
# El controlador tarda unos segundos en programar las reglas de un pod nuevo: se reintenta 60 s.
expect() { # expect <ns> <pod> <host> <puerto> open|blocked <descripción>
  local ns=$1 pod=$2 host=$3 port=$4 want=$5 what=$6 got start=$SECONDS
  while :; do
    if connects "$ns" "$pod" "$host" "$port"; then got=open; else got=blocked; fi
    [[ "$got" == "$want" ]] && { ok "$what ($host:$port → $got)"; return 0; }
    ((SECONDS - start < 60)) || { fail "$what: $host:$port debía estar '$want' y está '$got'"; return 0; }
    sleep 3
  done
}
DATA=techstore-data.svc.cluster.local APPS=techstore-apps.svc.cluster.local EDGE=techstore-edge.svc.cluster.local

# El pod sin permiso sí resuelve nombres: lo que falla después es la conexión, no el DNS.
if k -n techstore-apps exec security-probe -- nslookup "postgres.$DATA" >/dev/null 2>&1; then
  ok "un pod de techstore-apps resuelve nombres (DNS permitido)"
else
  fail "un pod de techstore-apps no resuelve nombres"
fi
expect techstore-data security-probe-allowed "postgres.$DATA" 5432 open "control: un pod con permiso (migración) sí llega a PostgreSQL"
expect techstore-apps security-probe "postgres.$DATA" 5432 blocked "un pod de techstore-apps sin permiso no llega a PostgreSQL"
expect techstore-apps security-probe "rabbitmq.$DATA" 5671 blocked "ni a RabbitMQ"
expect techstore-apps security-probe "redis.$DATA" 6379 blocked "ni a Redis"
expect techstore-apps security-probe "kong.$APPS" 8000 blocked "ni a Kong, aunque esté en su mismo namespace"
expect techstore-apps security-probe "order.$APPS" 3000 blocked "ni a otro servicio (Order)"
expect security-probe security-probe "kong.$APPS" 8000 blocked "un pod ajeno no llega a Kong"
expect security-probe security-probe "waf.$EDGE" 8443 blocked "un pod ajeno no llega al WAF"
expect security-probe security-probe "postgres.$DATA" 5432 blocked "un pod ajeno no llega a PostgreSQL"
expect security-probe security-probe "keycloak.techstore-identity.svc.cluster.local" 8443 blocked "un pod ajeno no llega a Keycloak"
expect security-probe security-probe "kps-prometheus.monitoring.svc.cluster.local" 9090 blocked "un pod ajeno no llega a Prometheus"

status="$(NODE_EXTRA_CA_CERTS=infra/certs/ca.crt node -e "fetch('$K8S_PUBLIC_URL/health').then(r => console.log(r.status), () => console.log('error'))")"
[[ "$status" == 200 ]] && ok "por el Ingress sí se llega al WAF ($K8S_PUBLIC_URL/health → 200)" ||
  fail "el WAF no responde por el Ingress ($status)"
status="$(NODE_EXTRA_CA_CERTS=infra/certs/ca.crt node -e "fetch('$K8S_PUBLIC_URL/api/products?pageSize=1').then(r => console.log(r.status), () => console.log('error'))")"
[[ "$status" == 200 ]] && ok "y la cadena Ingress → WAF → Kong → Catalog → PostgreSQL sigue funcionando (200)" ||
  fail "la API no responde por el Ingress ($status)"

log "Pod Security: el API server rechaza pods que no cumplen restricted"
out="$(k -n techstore-apps run security-root --image=postgres:16-alpine --restart=Never --dry-run=server \
  --overrides='{"spec":{"securityContext":{"runAsUser":0}}}' -- sleep 1 2>&1 || true)"
if grep -q 'violates PodSecurity "restricted' <<<"$out"; then
  ok "un pod que corre como root es rechazado en techstore-apps"
else
  fail "un pod root fue admitido en techstore-apps: $out"
fi

log "Secrets: ni en el repositorio ni en los logs"
tracked="$(git ls-files | grep -Ei '(^|/)\.env$|\.key$|\.pem$|\.p12$|kubeconfig|(^|/)secret[^/]*\.ya?ml$' | grep -v '\.tpl$' || true)"
[[ -z "$tracked" ]] && ok "git no versiona .env, llaves privadas ni manifiestos de Secret (solo plantillas .tpl)" ||
  fail "ficheros sensibles versionados: $tracked"
embedded="$(git grep -lE '^kind: Secret$' -- deploy | grep -v '\.tpl$' || true)"
[[ -z "$embedded" ]] && ok "ningún manifiesto versionado define un Secret con valores" || fail "Secrets en manifiestos: $embedded"
unrendered="$(git grep -L '\${' -- 'deploy/k8s/secrets/*.tpl' || true)"
[[ -z "$unrendered" ]] && ok "las plantillas de Secrets solo llevan marcadores \${…}" || fail "plantillas con valores fijos: $unrendered"

# Cada valor secreto del clúster se busca en los logs de todos los pods y en el repo. Los
# valores viajan por un fichero temporal de patrones, nunca por argumentos ni por la salida.
# En deploy/k8s/.build (ignorado por git) y con ruta relativa: el git de Windows no ve /tmp.
mkdir -p deploy/k8s/.build
patterns="deploy/k8s/.build/.secret-patterns.$$"
logs="deploy/k8s/.build/.pod-logs.$$"
placeholders=0
: >"$patterns"
: >"$logs"
chmod 600 "$patterns" "$logs"
trap 'rm -f "$patterns" "$logs"; cleanup' EXIT
for ref in techstore-data/postgres-credentials/POSTGRES_PASSWORD techstore-data/rabbitmq-credentials/RABBITMQ_PASSWORD \
  techstore-data/redis-credentials/REDIS_PASSWORD techstore-identity/keycloak-credentials/KEYCLOAK_ADMIN_PASSWORD \
  techstore-identity/keycloak-realm-secrets/CUSTOMER_PASSWORD techstore-identity/keycloak-realm-secrets/ADMIN_PASSWORD \
  techstore-identity/keycloak-realm-secrets/KEYCLOAK_TESTS_CLIENT_SECRET monitoring/grafana-admin/admin-password; do
  IFS=/ read -r ns name key <<<"$ref"
  k -n "$ns" get secret "$name" >/dev/null 2>&1 || continue
  value="$(secret_value "$ns" "$name" "$key")"
  [[ ${#value} -ge 8 ]] || continue
  # Las identidades de demostración pueden venir de .env con los valores de ejemplo públicos.
  if grep -qF -- "$value" .env.example; then placeholders=$((placeholders + 1)); continue; fi
  printf '%s\n' "$value" >>"$patterns"
done
count="$(wc -l <"$patterns")"
[[ "$placeholders" -eq 0 ]] || log "AVISO $placeholders credenciales de demostración usan el valor de ejemplo de .env.example: cámbialas en .env antes de crear el clúster"
for ns in techstore-edge techstore-apps techstore-data techstore-identity monitoring; do
  for pod in $(k -n "$ns" get pods -o name); do
    k -n "$ns" logs "$pod" --all-containers --tail=5000 >>"$logs" 2>/dev/null || true
  done
done
lines="$(wc -l <"$logs")"
if grep -qFf "$patterns" "$logs"; then
  fail "un valor secreto aparece en los logs de algún pod"
else
  ok "ninguno de los $count valores secretos aparece en los logs de los pods ($lines líneas revisadas)"
fi
if git grep -qFf "$patterns" -- . ':!.env.example'; then
  fail "un valor secreto del clúster está en un fichero versionado"
else
  ok "ninguno de esos valores está en ficheros versionados"
fi

[[ "$FAILED" -eq 0 ]] || die "hay comprobaciones de seguridad fallidas"
log "seguridad del clúster correcta"
