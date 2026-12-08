#!/usr/bin/env bash
# Comprueba que el CNI del clúster aplica NetworkPolicies de verdad (un CNI que las ignora
# las acepta sin error y deja pasar todo). Crea y borra el namespace netpol-test.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need kubectl k3d
require_cluster
DIR=deploy/k8s/tests/netpol
NS=netpol-test

cleanup() { k delete namespace "$NS" --ignore-not-found --wait=false >/dev/null 2>&1 || true; }
trap cleanup EXIT

probe() { k -n "$NS" exec "$1" -- wget -q -T 3 -O- http://server >/dev/null 2>&1; }

# El controlador tarda unos segundos en programar las reglas: se reintenta hasta 60 s.
expect() { # expect <cliente> open|blocked <descripción>
  local client=$1 want=$2 what=$3 got start=$SECONDS
  while :; do
    if probe "$client"; then got=open; else got=blocked; fi
    [[ "$got" == "$want" ]] && { log "OK    $what ($client → server: $got)"; return 0; }
    ((SECONDS - start < 60)) || die "FALLO $what: se esperaba '$want' y fue '$got'"
    sleep 2
  done
}

cleanup
k wait --for=delete "namespace/$NS" --timeout=120s >/dev/null 2>&1 || true
log "desplegando servidor y clientes en $NS"
k apply -f "$DIR/workloads.yaml" >/dev/null
k -n "$NS" wait --for=condition=Ready pod --all --timeout=180s >/dev/null
k -n "$NS" get pods -o custom-columns=POD:.metadata.name,NODO:.spec.nodeName --no-headers

expect client-allowed open "sin políticas: todo el tráfico pasa"
expect client-denied open "sin políticas: todo el tráfico pasa"

k apply -f "$DIR/default-deny.yaml" >/dev/null
expect client-allowed blocked "default-deny: se bloquea la entrada"
expect client-denied blocked "default-deny: se bloquea la entrada"

k apply -f "$DIR/allow-client.yaml" >/dev/null
expect client-allowed open "allow: pasa el cliente con role=allowed"
expect client-denied blocked "allow: sigue bloqueado el cliente sin permiso"

log "el CNI aplica NetworkPolicies"
