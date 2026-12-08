#!/usr/bin/env bash
# Construye las imágenes de servicios y frontends con un tag versionado y las importa en todos
# los nodos del clúster k3d. Uso: build.sh  (IMAGE_TAG=… para forzar el tag).
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need docker k3d git
require_cluster

# Tag = versión del despliegue + commit; «-dirty» si hay cambios sin commitear en el código
# que entra en las imágenes. Nunca `latest`: cada build es identificable y reproducible.
if [[ -z "${IMAGE_TAG:-}" ]]; then
  IMAGE_TAG="$(tr -d ' \r\n' <deploy/k8s/VERSION)-$(git rev-parse --short HEAD)"
  if [[ -n "$(git status --porcelain -- apps services packages infra/docker infra/nginx pnpm-lock.yaml)" ]]; then
    IMAGE_TAG="$IMAGE_TAG-dirty"
  fi
fi
[[ "$IMAGE_TAG" != latest ]] || die "el tag 'latest' no está permitido"

build() { # build <nombre> <dockerfile> [--build-arg …]
  local name=$1 dockerfile=$2
  shift 2
  log "construyendo techstore/$name:$IMAGE_TAG"
  docker build --quiet -f "$dockerfile" -t "techstore/$name:$IMAGE_TAG" \
    --label "org.opencontainers.image.version=$IMAGE_TAG" \
    --label "org.opencontainers.image.revision=$(git rev-parse HEAD)" "$@" . >/dev/null
}

build catalog services/catalog/Dockerfile
build inventory services/inventory/Dockerfile
for svc in order payment notification; do
  build "$svc" infra/docker/nest-service.Dockerfile --build-arg "SERVICE=$svc"
done
# Las URLs públicas quedan fijadas en el bundle: dependen de PUBLIC_HOST y de los puertos.
build shell infra/docker/spa.Dockerfile --build-arg APP=shell \
  --build-arg "API_URL=$K8S_PUBLIC_URL/api" \
  --build-arg "MFE_CATALOG_URL=$K8S_PUBLIC_URL/mfe/catalog" \
  --build-arg "MFE_CART_URL=$K8S_PUBLIC_URL/mfe/cart" \
  --build-arg "MFE_ORDERS_URL=$K8S_PUBLIC_URL/mfe/orders" \
  --build-arg "KEYCLOAK_REALM_URL=$K8S_KEYCLOAK_URL/realms/techstore"
for mfe in mfe-catalog mfe-cart mfe-orders; do
  build "$mfe" infra/docker/spa.Dockerfile --build-arg "APP=$mfe" \
    --build-arg "API_URL=$K8S_PUBLIC_URL/api" --build-arg "SHELL_URL=$K8S_PUBLIC_URL"
done

refs=()
for name in "${IMAGES[@]}"; do refs+=("techstore/$name:$IMAGE_TAG"); done

log "importando ${#refs[@]} imágenes en los nodos de '$CLUSTER'"
k3d image import -c "$CLUSTER" "${refs[@]}"

# Comprobación: cada nodo debe tener las 9 imágenes con este tag (crictl las lista como
# docker.io/techstore/<nombre>).
for node in $(cluster_nodes); do
  have="$(docker exec "$node" crictl images | awk -v t="$IMAGE_TAG" '$1 ~ /techstore\// && $2 == t' | wc -l)"
  [[ "$have" -eq "${#refs[@]}" ]] || die "$node tiene $have de ${#refs[@]} imágenes con el tag $IMAGE_TAG"
  log "$node: $have imágenes techstore/*:$IMAGE_TAG"
done

mkdir -p "$(dirname "$BUILD_ENV")"
cat >"$BUILD_ENV" <<ENV
IMAGE_TAG=$IMAGE_TAG
PUBLIC_HOST=$PUBLIC_HOST
PUBLIC_URL=$K8S_PUBLIC_URL
KEYCLOAK_PUBLIC_URL=$K8S_KEYCLOAK_URL
ENV
log "listo. Tag: $IMAGE_TAG (registrado en $BUILD_ENV)"
