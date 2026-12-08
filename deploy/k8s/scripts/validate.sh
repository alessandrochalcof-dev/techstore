#!/usr/bin/env bash
# Validación estática de los manifiestos, sin clúster (también en CI). Uso: validate.sh
#
#   1. `kustomize build` de cada overlay (dev, lite y lite con el componente de observabilidad).
#   2. kubeconform: cada recurso contra el esquema de su API (Kubernetes y CRD conocidos).
#   3. kube-linter: buenas prácticas (deploy/k8s/.kube-linter.yaml explica las excepciones).
#
# kubeconform y kube-linter se ejecutan como contenedores con versión fijada.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
need kubectl docker

OUT=deploy/k8s/.build/render
KUBECONFORM_IMAGE="${KUBECONFORM_IMAGE:-ghcr.io/yannh/kubeconform:v0.6.7}"
KUBE_LINTER_IMAGE="${KUBE_LINTER_IMAGE:-stackrox/kube-linter:v0.6.8}"
# Versión de Kubernetes contra la que se validan los esquemas (la de la imagen de k3s).
K8S_VERSION="$(sed -E 's/.*:v([0-9]+\.[0-9]+\.[0-9]+).*/\1/' <<<"$K3S_IMAGE")"
here="$(pwd -W 2>/dev/null || pwd)"

rm -rf "$OUT" && mkdir -p "$OUT/lite-observability"

build() { kubectl kustomize --load-restrictor LoadRestrictionsNone "$1" >"$2"; }

log "kustomize build: overlays dev y lite"
build deploy/k8s/overlays/dev "$OUT/dev.yaml"
build deploy/k8s/overlays/lite "$OUT/lite.yaml"
# lite con observabilidad opcional (lo que genera `K8S_OBSERVABILITY=true make k8s-deploy`).
cat >"$OUT/lite-observability/kustomization.yaml" <<YAML
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../../../overlays/lite
components:
  - ../../../components/observability
YAML
build "$OUT/lite-observability" "$OUT/lite-observability.yaml"
rm -rf "$OUT/lite-observability"
for f in "$OUT"/*.yaml; do
  log "  $(basename "$f"): $(grep -c '^kind: ' "$f") recursos"
done

log "kubeconform ${KUBECONFORM_IMAGE##*:} (esquemas de Kubernetes $K8S_VERSION y de los CRD)"
docker run --rm -v "$here/$OUT:/manifests:ro" "$KUBECONFORM_IMAGE" \
  -strict -summary -kubernetes-version "$K8S_VERSION" \
  -schema-location default \
  -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' \
  /manifests/dev.yaml /manifests/lite.yaml /manifests/lite-observability.yaml

log "kube-linter ${KUBE_LINTER_IMAGE##*:}"
docker run --rm -v "$here/$OUT:/manifests:ro" -v "$here/deploy/k8s/.kube-linter.yaml:/config.yaml:ro" \
  "$KUBE_LINTER_IMAGE" lint --config /config.yaml /manifests

log "manifiestos válidos"
