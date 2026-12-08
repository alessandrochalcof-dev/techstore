#!/usr/bin/env bash
# Funciones y variables comunes de los scripts de Kubernetes (se carga con `source`).
# Lee .env si existe; todo tiene un valor por defecto, así que funciona sin él.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"

# Git Bash y MSYS2 convierten los argumentos que empiezan por "/" en rutas de Windows; aquí
# todas las rutas son relativas a la raíz del repo, así que la conversión se desactiva.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

if [[ -f .env ]]; then set -a && . ./.env && set +a; fi

CLUSTER="${K8S_CLUSTER:-techstore}"
CTX="k3d-$CLUSTER"
OVERLAY="${K8S_OVERLAY:-dev}"
# Imagen de k3s fijada: el clúster es reproducible aunque cambie la versión de k3d.
K3S_IMAGE="${K3S_IMAGE:-rancher/k3s:v1.35.5-k3s1}"
API_PORT="${K8S_API_PORT:-6550}"
# Tiempo sin latidos del kubelet tras el que un nodo pasa a NotReady (por defecto 50 s en
# Kubernetes). Mientras tanto sus pods siguen en los Endpoints y parte del tráfico se pierde, así
# que aquí se acorta. Solo se aplica al crear el clúster.
NODE_GRACE="${K8S_NODE_GRACE:-20s}"

# Nombre o IP con que el navegador y el celular llegan al clúster. `localhost` = solo este
# equipo; la IP de la laptop en la red (p. ej. 192.168.1.50) = modo LAN.
PUBLIC_HOST="${PUBLIC_HOST:-localhost}"
HTTP_PORT="${WAF_HTTP_PORT:-80}"
HTTPS_PORT="${WAF_HTTPS_PORT:-443}"
KC_PORT="${KEYCLOAK_PORT:-8180}"

# En modo local los puertos solo escuchan en loopback; en modo LAN, en todas las interfaces.
case "$PUBLIC_HOST" in
  localhost | 127.0.0.1) BIND_ADDR=127.0.0.1 ;;
  *) BIND_ADDR=0.0.0.0 ;;
esac

if [[ "$HTTPS_PORT" == 443 ]]; then K8S_PUBLIC_URL="https://$PUBLIC_HOST"; else K8S_PUBLIC_URL="https://$PUBLIC_HOST:$HTTPS_PORT"; fi
K8S_KEYCLOAK_URL="https://$PUBLIC_HOST:$KC_PORT"

IMAGES=(catalog inventory order payment notification shell mfe-catalog mfe-cart mfe-orders)
BUILD_ENV=deploy/k8s/.build/images.env

log() { printf '[k8s] %s\n' "$*"; }
die() { printf '[k8s] error: %s\n' "$*" >&2; exit 1; }

need() {
  local tool
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || die "falta '$tool' en el PATH (ver docs/kubernetes.md)"
  done
}

# kubectl siempre contra el clúster de TechStore, sea cual sea el contexto actual.
k() { kubectl --context "$CTX" "$@"; }

cluster_exists() { k3d cluster list "$CLUSTER" >/dev/null 2>&1; }

require_cluster() { cluster_exists || die "no existe el clúster '$CLUSTER': ejecuta 'make k8s-up'"; }

cluster_nodes() { k3d node list -o json | tr -d ' \n' | grep -oE "\"name\":\"k3d-$CLUSTER-(server|agent)-[0-9]+\"" | cut -d'"' -f4; }

CERT_MANAGER_VERSION="${CERT_MANAGER_VERSION:-v1.21.3}"
# Trivy (escaneo de imágenes): versión y digest fijados, para no ejecutar un tag que cambie.
TRIVY_IMAGE="${TRIVY_IMAGE:-aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36}"
# kube-prometheus-stack (Prometheus, Alertmanager y Grafana): versión del chart fijada.
KPS_CHART_VERSION="${KPS_CHART_VERSION:-94.5.0}"
# Observabilidad: siempre en el overlay dev; en lite, solo con K8S_OBSERVABILITY=true.
if [[ "$OVERLAY" == dev ]]; then OBSERVABILITY=true; else OBSERVABILITY="${K8S_OBSERVABILITY:-false}"; fi
DATA_NS=techstore-data
TECHSTORE_NAMESPACES=(techstore-edge techstore-apps techstore-data techstore-identity monitoring)

# Valor de una clave de un Secret, sin imprimirlo (úsese solo en asignaciones).
secret_value() { k -n "$1" get secret "$2" -o "jsonpath={.data.$3}" | base64 -d; }
