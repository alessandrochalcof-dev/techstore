#!/usr/bin/env bash
# Escaneo de vulnerabilidades con Trivy (contenedor, sin instalar nada): las 9 imágenes propias
# del último `make k8s-build` y las de terceros que usan los manifiestos. Informes JSON en
# deploy/k8s/.build/trivy/ y un resumen por imagen. Falla si una imagen PROPIA tiene alguna
# vulnerabilidad CRITICAL con arreglo publicado (K8S_SCAN_FAIL_ON=none lo desactiva).
# No necesita el clúster: solo Docker.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need docker node kubectl
FAIL_ON="${K8S_SCAN_FAIL_ON:-critical}"
OUT=deploy/k8s/.build/trivy
mkdir -p "$OUT"

if [[ -n "${IMAGE_TAG:-}" ]]; then :; elif [[ -f "$BUILD_ENV" ]]; then IMAGE_TAG="$(sed -n 's/^IMAGE_TAG=//p' "$BUILD_ENV")"; fi
[[ -n "${IMAGE_TAG:-}" ]] || die "no hay imágenes construidas: ejecuta 'make k8s-build' (o define IMAGE_TAG)"

own=()
for name in "${IMAGES[@]}"; do own+=("techstore/$name:$IMAGE_TAG"); done
# Imágenes de terceros: las que declaran los manifiestos (overlay dev, con observabilidad).
mapfile -t third < <(kubectl kustomize --load-restrictor LoadRestrictionsNone deploy/k8s/overlays/dev |
  sed -n 's/^ *\(- \)\{0,1\}image: *//p' | tr -d "\"'" | grep -v '^techstore/' | sort -u)

scan() { # scan <imagen>: deja el informe JSON en $OUT
  local image=$1 file
  file="$OUT/$(tr '/:@' '___' <<<"$image").json"
  docker run --rm -v //var/run/docker.sock:/var/run/docker.sock -v techstore-trivy-cache:/root/.cache/ \
    "$TRIVY_IMAGE" image --quiet --scanners vuln --severity HIGH,CRITICAL --format json "$image" >"$file" ||
    { log "FALLO no se pudo escanear $image"; rm -f "$file"; return 1; }
}

log "Trivy ${TRIVY_IMAGE%%@*}: ${#own[@]} imágenes propias ($IMAGE_TAG) y ${#third[@]} de terceros"
rm -f "$OUT"/*.json
errors=0
for image in "${own[@]}" "${third[@]}"; do
  log "escaneando $image"
  scan "$image" || errors=1
done

node deploy/k8s/scripts/scan-report.mjs "$OUT" "$FAIL_ON" || errors=1
[[ "$errors" -eq 0 ]] || die "el escaneo encontró problemas (ver $OUT/resumen.md)"
log "escaneo terminado: $OUT/resumen.md"
