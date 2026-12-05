#!/usr/bin/env bash
# make prom-check: valida prometheus.yml, las reglas y alertmanager.yml con promtool y amtool
# (las mismas imágenes del compose). Sin certificados generados (CI) se omite la comprobación
# de que existen los ficheros referenciados (ca_file): --syntax-only.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PROM_IMAGE=prom/prometheus:v3.16.0
AM_IMAGE=prom/alertmanager:v0.28.1

mounts=(-v "$ROOT/infra/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro"
  -v "$ROOT/infra/prometheus/rules:/etc/prometheus/rules:ro")
syntax=(--syntax-only)
if [[ -s "$ROOT/infra/certs/ca.crt" ]]; then
  mounts+=(-v "$ROOT/infra/certs/ca.crt:/etc/techstore/tls/ca.crt:ro")
  syntax=()
fi

docker run --rm "${mounts[@]}" --entrypoint promtool "$PROM_IMAGE" \
  check config "${syntax[@]}" /etc/prometheus/prometheus.yml
docker run --rm -v "$ROOT/infra/prometheus/rules:/rules:ro" --entrypoint promtool "$PROM_IMAGE" \
  check rules /rules/recording.yml /rules/alerts.yml
docker run --rm -v "$ROOT/infra/alertmanager:/am:ro" --entrypoint amtool "$AM_IMAGE" \
  check-config /am/alertmanager.yml
