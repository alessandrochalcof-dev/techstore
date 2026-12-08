#!/usr/bin/env bash
# Ciclo de vida del clúster local k3d (1 server + 2 agents). Uso: cluster.sh up|down|status
set -euo pipefail
. "$(dirname "$0")/lib.sh"

wait_until() { # wait_until <segundos> <descripción> <comando…>
  local timeout=$1 what=$2 start=$SECONDS
  shift 2
  until "$@" >/dev/null 2>&1; do
    ((SECONDS - start < timeout)) || die "tiempo agotado (${timeout}s) esperando: $what"
    sleep 3
  done
}

up() {
  need docker k3d kubectl
  docker info >/dev/null 2>&1 || die "Docker no responde: abre Docker Desktop"
  if cluster_exists; then
    log "el clúster '$CLUSTER' ya existe: se arranca si estaba detenido"
    k3d cluster start "$CLUSTER" >/dev/null
    k3d kubeconfig merge "$CLUSTER" --kubeconfig-merge-default --kubeconfig-switch-context >/dev/null
  else
    # Compose y el clúster publican los mismos puertos: no pueden estar arriba a la vez.
    local port busy
    for port in "$HTTP_PORT" "$HTTPS_PORT" "$KC_PORT"; do
      busy="$(docker ps --filter "publish=$port" --format '{{.Names}}' | tr '\n' ' ')"
      [[ -z "$busy" ]] || die "el puerto $port lo usa el contenedor $busy(¿stack de Compose? ejecuta 'make down')"
    done
    if [[ "$BIND_ADDR" == 0.0.0.0 ]]; then
      log "modo LAN: los puertos se publican en todas las interfaces para $PUBLIC_HOST"
      if command -v ipconfig >/dev/null 2>&1 && ! ipconfig | grep -qF "$PUBLIC_HOST"; then
        log "aviso: $PUBLIC_HOST no aparece en 'ipconfig'; revisa que sea la IP de este equipo"
      fi
    fi
    log "creando el clúster '$CLUSTER' ($K3S_IMAGE): 1 server + 2 agents"
    # El balanceador de k3d reenvía los puertos públicos a los nodos; allí los recibe el
    # LoadBalancer de k3s (Traefik en 80/443 → WAF; Keycloak en su puerto).
    k3d cluster create "$CLUSTER" \
      --image "$K3S_IMAGE" --servers 1 --agents 2 \
      --api-port "127.0.0.1:$API_PORT" \
      --k3s-arg "--kube-controller-manager-arg=node-monitor-grace-period=$NODE_GRACE@server:*" \
      -p "$BIND_ADDR:$HTTP_PORT:80@loadbalancer" \
      -p "$BIND_ADDR:$HTTPS_PORT:443@loadbalancer" \
      -p "$BIND_ADDR:$KC_PORT:$KC_PORT@loadbalancer" \
      --kubeconfig-update-default --kubeconfig-switch-context \
      --wait --timeout 300s
  fi

  log "esperando a que los 3 nodos estén Ready"
  wait_until 180 "API del clúster" k get nodes
  k wait --for=condition=Ready node --all --timeout=180s >/dev/null
  local ready
  ready="$(k get nodes --no-headers | grep -cw Ready)"
  [[ "$ready" == 3 ]] || die "se esperaban 3 nodos Ready y hay $ready"

  log "esperando a metrics-server (lo instala k3s; lo necesita el HPA)"
  wait_until 180 "Deployment metrics-server" k -n kube-system get deploy metrics-server
  k -n kube-system rollout status deploy/metrics-server --timeout=180s >/dev/null
  wait_until 180 "kubectl top nodes" k top nodes

  log "aplicando namespaces"
  k apply -f deploy/k8s/base/namespaces.yaml

  k get nodes -o wide
  k top nodes
  log "listo. Contexto kubectl: $CTX"
  log "entrada pública: $K8S_PUBLIC_URL (HTTP $HTTP_PORT → HTTPS) · Keycloak: $K8S_KEYCLOAK_URL"
  log "siguiente: make k8s-build y make k8s-deploy"
}

down() {
  need k3d
  if cluster_exists; then
    k3d cluster delete "$CLUSTER"
  else
    log "no existe el clúster '$CLUSTER'"
  fi
}

status() {
  need docker k3d kubectl
  require_cluster
  echo "== Clúster"
  k3d cluster list "$CLUSTER"
  echo "== Nodos"
  k get nodes -o wide
  echo "== Uso de recursos (metrics-server)"
  k top nodes || echo "(metrics-server aún no responde)"
  echo "== Pods por namespace y estado"
  k get pods -A --no-headers | awk '{c[$1" "$4]++} END {for (i in c) print c[i], i}' | sort -k2 | column -t
  echo "== Pods que no están Running/Completed"
  k get pods -A --no-headers | awk '$4 != "Running" && $4 != "Completed"' | grep . || echo "(ninguno)"
  echo "== Pods de TechStore"
  local ns
  for ns in techstore-edge techstore-apps techstore-data techstore-identity monitoring; do
    k get pods -n "$ns" -o wide --no-headers 2>/dev/null | sed "s/^/$ns  /"
  done | grep . || echo "(sin pods todavía)"
  echo "== Últimos eventos de tipo Warning"
  k get events -A --field-selector type=Warning --sort-by=.lastTimestamp 2>/dev/null | tail -n 15 | grep . || echo "(ninguno)"
  echo "== Imágenes de TechStore por nodo"
  local node
  for node in $(cluster_nodes); do
    printf '%s: %s\n' "$node" "$(docker exec "$node" crictl images 2>/dev/null | grep -c 'techstore/' || true)"
  done
  if [[ -f "$BUILD_ENV" ]]; then echo "== Último build"; cat "$BUILD_ENV"; fi
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  status) status ;;
  *) die "uso: cluster.sh up|down|status" ;;
esac
