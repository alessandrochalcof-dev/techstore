#!/usr/bin/env bash
# Genera una CA local de desarrollo y un certificado TLS por componente (solo desarrollo).
# Idempotente: no regenera nada que ya exista, siga firmado por la CA y no caduque en 30 días.
# Uso: infra/certs/generate.sh  (o `make certs`). Salida en infra/certs/ (ignorada por git).
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
DAYS_CA=3650
DAYS_CERT=825          # máximo que aceptan los navegadores para certificados de servidor
RENEW_BEFORE=$((30 * 24 * 3600))

# Componente → nombres DNS en la red de Docker (además de localhost y 127.0.0.1).
COMPONENTS=(waf kong keycloak rabbitmq postgres catalog inventory order payment notification
  shell mfe-catalog mfe-cart mfe-orders postgres-exporter redis-exporter waf-exporter
  waf-log-exporter alertmanager alert-logger)

log() { printf '[certs] %s\n' "$*"; }

ca_ok() {
  [[ -s "$DIR/ca.key" && -s "$DIR/ca.crt" ]] &&
    openssl x509 -in "$DIR/ca.crt" -noout -checkend "$RENEW_BEFORE" >/dev/null 2>&1
}

cert_ok() {
  local name=$1
  [[ -s "$DIR/$name/tls.key" && -s "$DIR/$name/tls.crt" ]] &&
    openssl verify -CAfile "$DIR/ca.crt" "$DIR/$name/tls.crt" >/dev/null 2>&1 &&
    openssl x509 -in "$DIR/$name/tls.crt" -noout -checkend "$RENEW_BEFORE" >/dev/null 2>&1
}

umask 077

if ca_ok; then
  log "CA existente: $DIR/ca.crt"
else
  log "creando CA local"
  # Si Docker arrancó antes que este script, creó carpetas vacías en lugar de estos archivos.
  rm -rf "$DIR/ca.key" "$DIR/ca.crt" "$DIR/ca.srl"
  openssl req -x509 -new -nodes -newkey rsa:4096 -sha256 -days "$DAYS_CA" \
    -keyout "$DIR/ca.key" -out "$DIR/ca.crt" \
    -subj "/O=TechStore Dev/CN=TechStore Dev CA" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null ||
    { log "error: openssl no pudo crear la CA"; exit 1; }
  # Una CA nueva invalida todos los certificados anteriores.
  for name in "${COMPONENTS[@]}"; do rm -rf "${DIR:?}/$name"; done
fi
chmod 644 "$DIR/ca.crt"

for name in "${COMPONENTS[@]}"; do
  if cert_ok "$name"; then
    log "$name: vigente"
    continue
  fi
  log "$name: generando"
  # Si Docker arrancó antes que este script, creó carpetas vacías en lugar de tls.crt/tls.key.
  rm -rf "${DIR:?}/$name"
  mkdir -p "$DIR/$name"
  ext="$(mktemp)"
  cat >"$ext" <<EXT
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth,clientAuth
subjectAltName=DNS:$name,DNS:techstore-$name-1,DNS:localhost,IP:127.0.0.1
EXT
  openssl req -new -nodes -newkey rsa:2048 -sha256 \
    -keyout "$DIR/$name/tls.key" -out "$DIR/$name/tls.csr" \
    -subj "/O=TechStore Dev/CN=$name" 2>/dev/null ||
    { log "error: openssl no pudo crear la llave de $name"; exit 1; }
  openssl x509 -req -in "$DIR/$name/tls.csr" -CA "$DIR/ca.crt" -CAkey "$DIR/ca.key" \
    -CAcreateserial -CAserial "$DIR/ca.srl" -days "$DAYS_CERT" -sha256 \
    -extfile "$ext" -out "$DIR/$name/tls.crt" 2>/dev/null ||
    { log "error: openssl no pudo firmar el certificado de $name"; exit 1; }
  rm -f "$ext" "$DIR/$name/tls.csr"
  # Los contenedores corren con usuarios distintos: el certificado es público; la llave,
  # legible por el contenedor que la monta (se ajustará al activar TLS en cada servicio).
  chmod 644 "$DIR/$name/tls.crt"
  chmod 644 "$DIR/$name/tls.key"
done

log "listo. Verificar: openssl verify -CAfile infra/certs/ca.crt infra/certs/*/tls.crt"
