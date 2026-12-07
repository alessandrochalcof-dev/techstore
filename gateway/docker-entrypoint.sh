#!/bin/sh
# Prepara gateway/kong.yml y arranca Kong:
# 1. Descarga la clave pública RS256 del realm de Keycloak (Kong OSS no sabe leer una JWKS).
# 2. Sustituye ${VAR} por variables de entorno.
# Si Keycloak rota la clave del realm hay que reiniciar Kong (ver docs/decisiones.md).
set -eu

for var in KEYCLOAK_INTERNAL_HOST KEYCLOAK_INTERNAL_PORT KEYCLOAK_REALM KEYCLOAK_ISSUER CORS_ORIGINS \
  AUTH_RATE_LIMIT_PER_MINUTE GLOBAL_RATE_LIMIT_PER_MINUTE; do
  eval "value=\${$var:-}"
  [ -n "$value" ] || { echo "{\"level\":\"error\",\"message\":\"Falta $var\"}" >&2; exit 1; }
done
CA_FILE=/etc/techstore/tls/ca.crt

# GET /realms/<realm> por HTTPS devuelve `public_key` (SubjectPublicKeyInfo en base64) de la
# clave RS256 activa. La imagen de Kong no trae cliente HTTPS para scripts: se usa openssl
# s_client validando la CA local y el nombre del host (HTTP/1.0: respuesta sin chunked).
# Se reintenta mientras Keycloak arranca; cada intento tiene un tope de tiempo, porque una
# conexión que la red descarta (p. ej. una NetworkPolicy aún sin programar para un pod recién
# creado) dejaría a s_client esperando para siempre. El PEM queda con "\n" escapados para ir en una
# cadena YAML entre comillas dobles.
fetch_realm() {
  printf 'GET /realms/%s HTTP/1.0\r\nHost: %s\r\n\r\n' "$KEYCLOAK_REALM" "$KEYCLOAK_INTERNAL_HOST" |
    timeout 15 openssl s_client -quiet -connect "$KEYCLOAK_INTERNAL_HOST:$KEYCLOAK_INTERNAL_PORT" \
      -servername "$KEYCLOAK_INTERNAL_HOST" -verify_hostname "$KEYCLOAK_INTERNAL_HOST" \
      -CAfile "$CA_FILE" -verify_return_error 2>/dev/null
}
KEYCLOAK_PUBLIC_KEY_PEM=""
try=0
while [ -z "$KEYCLOAK_PUBLIC_KEY_PEM" ]; do
  try=$((try + 1))
  KEYCLOAK_PUBLIC_KEY_PEM="$(fetch_realm | perl -MJSON::PP -0777 -ne '
    my ($head, $body) = split /\r\n\r\n/, $_, 2;
    exit 0 unless defined $head && $head =~ m{^HTTP/\S+ 200};
    my $key = decode_json($body)->{public_key} or exit 0;
    my @lines = ($key =~ /(.{1,64})/g);
    print join("\\n", "-----BEGIN PUBLIC KEY-----", @lines, "-----END PUBLIC KEY-----");
  ' || true)"
  if [ -z "$KEYCLOAK_PUBLIC_KEY_PEM" ]; then
    [ "$try" -lt 60 ] || { echo '{"level":"error","message":"no se pudo obtener la clave pública del realm"}' >&2; exit 1; }
    echo "{\"level\":\"warn\",\"message\":\"esperando a Keycloak por HTTPS ($try)\"}" >&2
    sleep 2
  fi
done
export KEYCLOAK_PUBLIC_KEY_PEM

# CA local (make certs) con la que Kong valida el certificado HTTPS de cada servicio; con "\n"
# escapados para la cadena YAML.
TECHSTORE_CA_PEM="$(perl -0pe 's/\s+\z//; s/\n/\\n/g' "$CA_FILE")"
export TECHSTORE_CA_PEM
echo '{"level":"info","message":"clave pública RS256 del realm cargada desde Keycloak"}'

# KONG_RENDER_ONLY=<ruta>: solo genera la configuración y termina. Lo usa el Job de Kubernetes
# que la publica como ConfigMap para el Deployment de Kong (deploy/k8s/base/apps/kong.yaml).
OUT="${KONG_RENDER_ONLY:-/tmp/kong.yml}"
perl -pe 's/\$\{(\w+)\}/exists $ENV{$1} ? $ENV{$1} : die "Variable no definida: $1\n"/ge' \
  /kong/kong.yml > "$OUT"
[ -z "${KONG_RENDER_ONLY:-}" ] || exit 0
export KONG_DECLARATIVE_CONFIG=/tmp/kong.yml
exec /docker-entrypoint.sh kong docker-start
