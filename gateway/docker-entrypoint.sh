#!/bin/sh
# Renderiza gateway/kong.yml sustituyendo ${VAR} por variables de entorno y arranca Kong.
set -eu

for var in JWT_SECRET JWT_ISSUER CORS_ORIGINS AUTH_RATE_LIMIT_PER_MINUTE GLOBAL_RATE_LIMIT_PER_MINUTE; do
  eval "value=\${$var:-}"
  [ -n "$value" ] || { echo "{\"level\":\"error\",\"message\":\"Falta $var\"}" >&2; exit 1; }
done

perl -pe 's/\$\{(\w+)\}/exists $ENV{$1} ? $ENV{$1} : die "Variable no definida: $1\n"/ge' \
  /kong/kong.yml > /tmp/kong.yml
export KONG_DECLARATIVE_CONFIG=/tmp/kong.yml
exec /docker-entrypoint.sh kong docker-start
