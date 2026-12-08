#!/usr/bin/env bash
# Demos de escalado y resiliencia (paso K7). Uso: demo.sh hpa | rollout | failover
#
#   hpa       carga con k6 sobre POST /api/orders y evolución de las réplicas de los HPA.
#   rollout   versión nueva de un servicio y rollback, con compras continuas y cero errores.
#   failover  detiene un nodo agent, sigue comprando, muestra los pods reprogramados y lo reinicia.
#
# Están pensadas para el overlay dev (dos réplicas de cada componente sin estado).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need kubectl k3d docker node
require_cluster

APPS_NS=techstore-apps
WORK=deploy/k8s/.build/demo
mkdir -p "$WORK"

# Credenciales de prueba, leídas de los Secrets del clúster a variables de entorno (no se imprimen).
load_test_credentials() {
  local key
  for key in CUSTOMER_EMAIL CUSTOMER_PASSWORD KEYCLOAK_TESTS_CLIENT_SECRET; do
    export "$key=$(secret_value techstore-identity keycloak-realm-secrets "$key")"
  done
  export NODE_EXTRA_CA_CERTS=infra/certs/ca.crt
  export E2E_API_URL="$K8S_PUBLIC_URL/api" KEYCLOAK_PUBLIC_URL="$K8S_KEYCLOAK_URL"
}

hr() { printf '\n[k8s] ── %s ──\n' "$*"; }

# --- compras en bucle en segundo plano (rollout y failover) ---------------------------------
LOOP_PID=""
start_buy_loop() { # intervalo_ms token_de_pago
  rm -f "$WORK/stop" "$WORK/summary.json"
  STOP_FILE="$WORK/stop" SUMMARY_FILE="$WORK/summary.json" INTERVAL_MS="$1" PAYMENT_TOKEN="$2" \
    node deploy/k8s/tests/demo/buy-loop.mjs &
  LOOP_PID=$!
}

stop_buy_loop() {
  [[ -n "$LOOP_PID" ]] || return 0
  : >"$WORK/stop"
  wait "$LOOP_PID" || die "el bucle de compras terminó con error"
  LOOP_PID=""
}

summary_field() { node -e 'const s=require("./"+process.argv[1]);const v=s[process.argv[2]];console.log(typeof v==="object"&&v!==null?JSON.stringify(v):v)' "$WORK/summary.json" "$1"; }

print_summary() {
  log "compras enviadas:  $(summary_field sent)"
  log "aceptadas (201):   $(summary_field accepted)"
  log "fallidas:          $(summary_field failed) ($(summary_field failedPercent) %)  motivos: $(summary_field reasons)"
  [[ "$(summary_field failed)" == 0 ]] ||
    log "ventana de fallos: del segundo $(summary_field firstFailureAt) al $(summary_field lastFailureAt) del bucle"
  log "estado final:      $(summary_field final)"
}

# --- 1. HPA --------------------------------------------------------------------------------
demo_hpa() {
  local rate="${RATE:-15}" duration="${DURATION:-3m}" net="container:k3d-$CLUSTER-serverlb" here
  here="$(pwd -W 2>/dev/null || pwd)"
  load_test_credentials

  replicas_total() { k -n "$APPS_NS" get hpa -o 'jsonpath={range .items[*]}{.status.currentReplicas}{"\n"}{end}' | awk '{s+=$1} END {print s+0}'; }
  local base settle=$SECONDS
  base="$(k -n "$APPS_NS" get hpa -o 'jsonpath={range .items[*]}{.spec.minReplicas}{"\n"}{end}' | awk '{s+=$1} END {print s+0}')"

  # Un despliegue reciente puede haber dejado réplicas de más (el arranque de Node gasta CPU):
  # se espera a que los HPA vuelvan al mínimo para que la subida se vea desde el principio.
  while (($(replicas_total) > base)); do
    ((SECONDS - settle < 420)) || die "los HPA no volvieron al mínimo en 7 minutos: $(k -n "$APPS_NS" get hpa --no-headers | awk '{printf "%s=%s ", $1, $(NF-1)}')"
    ((SECONDS - settle)) || log "hay réplicas por encima del mínimo: esperando a que los HPA las retiren"
    sleep 15
  done

  hr "estado inicial de los HPA"
  k -n "$APPS_NS" get hpa

  hr "carga: k6, $rate pedidos/s durante $duration contra POST /api/orders (por el Ingress)"
  # k6 comparte la red del balanceador de k3d: `localhost` es la misma entrada que usa el
  # navegador (Traefik → WAF → Kong), con el certificado válido para ese nombre. Dentro de esa
  # red el balanceador escucha siempre en el 443, sea cual sea el puerto publicado en el equipo.
  docker run --rm --network "$net" \
    -v "$here/tests/load:/scripts:ro" -v "$here/infra/certs/ca.crt:/etc/techstore/tls/ca.crt:ro" \
    -e SSL_CERT_FILE=/etc/techstore/tls/ca.crt \
    -e API_URL="https://localhost/api" -e KEYCLOAK_URL="https://localhost:$KC_PORT" \
    -e RATE="$rate" -e DURATION="$duration" -e PAYMENT_TOKEN="${PAYMENT_TOKEN:-tok_chargeDeclined}" \
    -e KEYCLOAK_TESTS_CLIENT_SECRET -e CUSTOMER_EMAIL -e CUSTOMER_PASSWORD \
    grafana/k6:1.4.2 run --quiet --no-color /scripts/orders.k6.js >"$WORK/k6.log" 2>&1 &
  local k6_pid=$! start=$SECONDS peak=0 now


  while kill -0 "$k6_pid" 2>/dev/null; do
    sleep 15
    log "t=$((SECONDS - start)) s (con carga)"
    k -n "$APPS_NS" get hpa --no-headers
    now="$(replicas_total)"
    ((now > peak)) && peak=$now
  done
  wait "$k6_pid" || log "k6 terminó con umbrales incumplidos (ver el resumen): es una prueba de carga, no falla la demo"
  hr "resumen de k6"
  grep -E 'orders_created|orders_rate_limited|http_req_duration|http_req_failed|checks_succeeded|✓|✗' "$WORK/k6.log" | sed 's/^/  /' || cat "$WORK/k6.log"
  ((peak > base)) || die "ningún HPA escaló: réplicas totales $peak (mínimo $base). Prueba con RATE más alto"
  log "réplicas totales en el pico: $peak (mínimo $base)"

  hr "sin carga: los HPA esperan 2 minutos y quitan 1 pod por minuto"
  local wait_down="${K8S_DEMO_SCALE_DOWN_TIMEOUT:-600}"
  start=$SECONDS
  while true; do
    sleep 30
    log "t=$((SECONDS - start)) s (sin carga)"
    k -n "$APPS_NS" get hpa --no-headers
    now="$(replicas_total)"
    ((now <= base)) && break
    ((SECONDS - start < wait_down)) || die "las réplicas no volvieron al mínimo en $wait_down s"
  done
  log "demo HPA correcta: las réplicas subieron hasta $peak y volvieron a $base"
}

# --- 2. Rolling update y rollback ------------------------------------------------------------
demo_rollout() {
  local svc="${K8S_DEMO_SERVICE:-order}" current new
  load_test_credentials
  current="$(k -n "$APPS_NS" get deploy "$svc" -o "jsonpath={.spec.template.spec.containers[?(@.name=='$svc')].image}")"
  [[ -n "$current" ]] || die "no existe el Deployment $svc con un contenedor $svc"
  new="${current%-demo}-demo"

  hr "versión nueva de $svc: $new"
  # La misma imagen con otro tag: basta para que Kubernetes haga un rolling update real
  # (pods nuevos, readiness, retirada de los viejos) sin tener que recompilar.
  docker tag "$current" "$new"
  k3d image import "$new" -c "$CLUSTER" >/dev/null
  k -n "$APPS_NS" get deploy "$svc" -o 'jsonpath=estrategia: maxSurge={.spec.strategy.rollingUpdate.maxSurge} maxUnavailable={.spec.strategy.rollingUpdate.maxUnavailable}{"\n"}'

  hr "carga continua: 2 compras por segundo (pago rechazado: la saga compensa y no gasta stock)"
  start_buy_loop 500 tok_chargeDeclined
  trap 'touch "$WORK/stop"' EXIT
  sleep 10

  hr "rolling update → $new"
  k -n "$APPS_NS" set image "deploy/$svc" "$svc=$new" >/dev/null
  k -n "$APPS_NS" annotate "deploy/$svc" --overwrite kubernetes.io/change-cause="demo: $new" >/dev/null
  k -n "$APPS_NS" rollout status "deploy/$svc" --timeout=300s
  k -n "$APPS_NS" get pods -l "app.kubernetes.io/name=$svc" \
    -o 'custom-columns=POD:.metadata.name,IMAGEN:.spec.containers[0].image,NODO:.spec.nodeName,LISTO:.status.containerStatuses[0].ready'
  sleep 10

  hr "rollback a la versión anterior"
  k -n "$APPS_NS" rollout undo "deploy/$svc" >/dev/null
  k -n "$APPS_NS" rollout status "deploy/$svc" --timeout=300s
  k -n "$APPS_NS" get pods -l "app.kubernetes.io/name=$svc" \
    -o 'custom-columns=POD:.metadata.name,IMAGEN:.spec.containers[0].image,NODO:.spec.nodeName,LISTO:.status.containerStatuses[0].ready'
  sleep 10

  hr "resultado"
  stop_buy_loop
  trap - EXIT
  print_summary
  local after
  after="$(k -n "$APPS_NS" get deploy "$svc" -o "jsonpath={.spec.template.spec.containers[?(@.name=='$svc')].image}")"
  [[ "$after" == "$current" ]] || die "tras el rollback la imagen es $after y debía ser $current"
  [[ "$(summary_field failed)" == 0 ]] || die "hubo compras fallidas durante la actualización o el rollback"
  [[ "$(summary_field final)" != *PENDING* ]] || die "quedaron pedidos sin terminar (PENDING)"
  log "demo rollout correcta: $(summary_field sent) compras, 0 errores, imagen de nuevo en $current"
}

# --- 3. Caída de un nodo ----------------------------------------------------------------------
# Piezas de una sola réplica que no son de la aplicación o no se pueden duplicar aquí: Traefik,
# CoreDNS y Keycloak. Si el nodo que se detiene aloja una, la demo mediría la caída de esa pieza
# y no la de un nodo de aplicación (ver "Qué sobrevive" en docs/kubernetes.md).
singletons_on() { # nodo → "namespace/pod" de cada pieza única que corre en él
  k get pods -A --field-selector "spec.nodeName=$1" --no-headers -o 'custom-columns=NS:.metadata.namespace,POD:.metadata.name' |
    awk '$1 == "kube-system" && $2 ~ /^(traefik|coredns)-/ || $1 == "techstore-identity" && $2 ~ /^keycloak-/ {print $1 "/" $2}'
}

# Nodo agent a detener: el que aloja menos piezas únicas (nunca el server, que tiene los datos).
pick_node() {
  local node best="" count best_count=99
  for node in $(cluster_nodes | grep -- '-agent-' | sort); do
    count="$(singletons_on "$node" | wc -l)"
    if ((count < best_count)); then best=$node best_count=$count; fi
  done
  echo "$best"
}

# Saca del nodo las piezas únicas antes de empezar: se impide programar pods nuevos en él
# (cordon), se borran esos pods para que se recreen en otro nodo y se vuelve a permitir.
evacuate_singletons() {
  local node=$1 item ns
  [[ -n "$(singletons_on "$node")" ]] || return 0
  hr "preparación: $node aloja piezas de una sola réplica; se mueven a otro nodo antes de la demo"
  k cordon "$node" >/dev/null
  for item in $(singletons_on "$node"); do
    log "  moviendo $item"
    k -n "${item%%/*}" delete pod "${item##*/}" --wait=false >/dev/null
  done
  for ns in kube-system/traefik kube-system/coredns techstore-identity/keycloak; do
    k -n "${ns%%/*}" rollout status "deploy/${ns##*/}" --timeout=300s >/dev/null
  done
  k uncordon "$node" >/dev/null
  [[ -z "$(singletons_on "$node")" ]] || die "no se pudieron mover las piezas únicas fuera de $node"
  sleep 10
}

unavailable_deployments() {
  k get deploy -A -o 'jsonpath={range .items[*]}{.metadata.namespace}/{.metadata.name} {.spec.replicas} {.status.availableReplicas}{"\n"}{end}' |
    awk '$1 ~ /^techstore-/ && $2 != ($3 == "" ? 0 : $3) {printf "%s(%s/%s) ", $1, ($3 == "" ? 0 : $3), $2}'
}

inventory_sql() {
  k -n "$DATA_NS" exec postgres-0 -- psql -q -v ON_ERROR_STOP=1 -U "$(secret_value "$DATA_NS" postgres-credentials POSTGRES_USER)" -d inventory_db -c "$1" >/dev/null
}

restore_stock() {
  inventory_sql 'UPDATE stock s SET available = b.available FROM demo_stock_backup b WHERE s.product_id = b.product_id;
    DROP TABLE demo_stock_backup'
}

# Reinicia los Deployments de la entrada y de las aplicaciones (rolling update, sin corte) para
# que el planificador vuelva a repartir los pods entre los nodos.
rebalance() {
  local ns d
  for ns in techstore-edge "$APPS_NS"; do
    k -n "$ns" rollout restart deploy >/dev/null
  done
  for ns in techstore-edge "$APPS_NS"; do
    for d in $(k -n "$ns" get deploy -o name); do k -n "$ns" rollout status "$d" --timeout=300s >/dev/null; done
  done
  pods_per_node
}

pods_per_node() {
  k get pods -A --no-headers -o 'custom-columns=NS:.metadata.namespace,NODO:.spec.nodeName,FASE:.status.phase' |
    awk '$1 ~ /^techstore-(apps|edge)$/ && $3 == "Running" {n[$2]++} END {for (x in n) printf "  %-26s %d pods\n", x, n[x]}' | sort
}

demo_failover() {
  local node="${K8S_DEMO_NODE:-}" max_failed="${K8S_DEMO_MAX_FAILED_PERCENT:-25}" stopped_at stopped_iso state
  load_test_credentials
  [[ -n "$node" ]] || node="$(pick_node)"
  cluster_nodes | grep -qx "$node" || die "no existe el nodo $node"
  [[ "$node" == *-agent-* ]] || die "$node no es un nodo agent (el server aloja los datos y el plano de control)"
  trap 'k uncordon "$node" >/dev/null 2>&1 || true' EXIT
  evacuate_singletons "$node"
  trap - EXIT
  [[ -z "$(unavailable_deployments)" ]] || die "hay Deployments sin todas sus réplicas antes de empezar: $(unavailable_deployments)"

  if (($(pods_per_node | awk -v n="$node" '$1 == n {print $2}') + 0 < 5)); then
    hr "$node aloja pocos pods (p. ej. tras una caída anterior): se reparten antes de empezar"
    rebalance
  fi

  hr "nodo que se va a detener: $node. Pods de TechStore que corren en él"
  k get pods -A --field-selector "spec.nodeName=$node" --no-headers | awk '$1 ~ /^techstore-/ {printf "  %-20s %s\n", $1, $2}'

  # Cada compra aprobada gasta una unidad. Se guarda el stock, se sube a 500 mientras dura la
  # demo y al final se restaura, para que se pueda repetir y no altere los datos sembrados (las
  # pruebas E2E cuentan con un producto con poco stock).
  inventory_sql 'DROP TABLE IF EXISTS demo_stock_backup;
    CREATE TABLE demo_stock_backup AS SELECT product_id, available FROM stock;
    UPDATE stock SET available = 500 WHERE available < 500'

  hr "compras en bucle: 1 por segundo, pago aprobado (cada una recorre la saga completa)"
  local loop_started=$SECONDS detected recovered
  start_buy_loop 1000 tok_visa
  trap 'touch "$WORK/stop"; docker start "$node" >/dev/null 2>&1 || true; restore_stock || true' EXIT
  sleep 15

  hr "docker stop $node"
  stopped_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  docker stop "$node" >/dev/null
  stopped_at=$SECONDS
  while true; do
    sleep 5
    state="$(k get node "$node" --no-headers | awk '{print $2}')"
    log "t=$((SECONDS - stopped_at)) s  nodo: $state  Deployments incompletos: $(unavailable_deployments)"
    [[ "$state" == NotReady && -z "${detected:-}" ]] && detected=$((SECONDS - loop_started))
    [[ "$state" == NotReady && -z "$(unavailable_deployments)" ]] && break
    ((SECONDS - stopped_at < 300)) || die "los pods no se reprogramaron en 300 s"
  done
  log "todos los Deployments recuperaron sus réplicas $((SECONDS - stopped_at)) s después de la caída"
  recovered=$((SECONDS - loop_started))
  sleep 20

  hr "pods reprogramados en los otros nodos (creados tras la caída)"
  k get pods -A --sort-by=.metadata.creationTimestamp --no-headers \
    -o 'custom-columns=NS:.metadata.namespace,POD:.metadata.name,NODO:.spec.nodeName,FASE:.status.phase,CREADO:.metadata.creationTimestamp' |
    awk -v since="$stopped_iso" '$1 ~ /^techstore-/ && $4 == "Running" && $5 >= since {printf "  %-20s %-36s %s\n", $1, $2, $3}'
  sleep 10

  hr "docker start $node"
  docker start "$node" >/dev/null
  k wait --for=condition=Ready "node/$node" --timeout=180s >/dev/null
  k get nodes --no-headers | awk '{printf "  %-26s %s\n", $1, $2}'
  sleep 10

  hr "resultado"
  stop_buy_loop
  trap - EXIT
  restore_stock
  print_summary
  # Resultado por fases. Hasta que Kubernetes marca el nodo como NotReady, sus pods siguen en los
  # Endpoints y parte del tráfico va a un nodo que ya no responde. Mientras se recrean los pods
  # puede fallar alguna compra más. Con las réplicas completas no debe fallar ninguna.
  local stop_s=$((stopped_at - loop_started)) phase
  phase() { # campo desde hasta → cuántos eventos de ese campo caen en [desde, hasta)
    node -e 'const [f,k,a,b]=process.argv.slice(1);console.log(require("./"+f)[k].filter(t=>t>=+a&&t<+b).length)' "$WORK/summary.json" "$1" "$2" "$3"
  }
  log "nodo detenido en el segundo $stop_s del bucle · NotReady en el $detected · réplicas completas en el $recovered"
  log "  antes de la caída:           $(phase acceptedSeconds 0 "$stop_s") aceptadas, $(phase failureSeconds 0 "$stop_s") fallidas"
  log "  hasta detectar el nodo:      $(phase acceptedSeconds "$stop_s" "$detected") aceptadas, $(phase failureSeconds "$stop_s" "$detected") fallidas"
  log "  mientras se recrean los pods: $(phase acceptedSeconds "$detected" "$recovered") aceptadas, $(phase failureSeconds "$detected" "$recovered") fallidas"
  log "  con las réplicas completas:  $(phase acceptedSeconds "$recovered" 99999) aceptadas, $(phase failureSeconds "$recovered" 99999) fallidas"
  [[ "$(summary_field final)" != *PENDING* ]] || die "quedaron pedidos sin terminar (PENDING)"
  (($(phase acceptedSeconds "$stop_s" "$recovered") > 0)) || die "la tienda no aceptó ninguna compra con el nodo detenido"
  [[ "$(phase failureSeconds "$recovered" 99999)" == 0 ]] || die "siguieron fallando compras con todas las réplicas recuperadas"
  awk -v f="$(summary_field failedPercent)" -v m="$max_failed" 'BEGIN {exit !(f <= m)}' ||
    die "fallaron el $(summary_field failedPercent) % de las compras (máximo aceptado: $max_failed %)"

  hr "reparto: los pods no vuelven solos al nodo recuperado; se reinician los Deployments (sin corte)"
  rebalance
  log "demo failover correcta: la tienda siguió atendiendo compras con $node detenido"
}

case "${1:-}" in
  hpa) demo_hpa ;;
  rollout) demo_rollout ;;
  failover) demo_failover ;;
  *) die "uso: demo.sh hpa | rollout | failover" ;;
esac
