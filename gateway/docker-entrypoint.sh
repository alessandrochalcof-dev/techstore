#!/bin/sh
# Prepara gateway/kong.yml y arranca Kong:
# 1. Descarga la clave pública RS256 del realm de Keycloak (Kong OSS no sabe leer una JWKS).
# 2. Sustituye ${VAR} por variables de entorno.
# Si Keycloak rota la clave del realm hay que reiniciar Kong (ver docs/decisiones.md).
set -eu

for var in KEYCLOAK_INTERNAL_URL KEYCLOAK_REALM KEYCLOAK_ISSUER CORS_ORIGINS \
  AUTH_RATE_LIMIT_PER_MINUTE GLOBAL_RATE_LIMIT_PER_MINUTE; do
  eval "value=\${$var:-}"
  [ -n "$value" ] || { echo "{\"level\":\"error\",\"message\":\"Falta $var\"}" >&2; exit 1; }
done

# GET /realms/<realm> devuelve `public_key` (SubjectPublicKeyInfo en base64) de la clave RS256
# activa. Se reintenta mientras Keycloak arranca. El PEM queda con "\n" escapados para ir en
# una cadena YAML entre comillas dobles.
KEYCLOAK_PUBLIC_KEY_PEM="$(perl -MHTTP::Tiny -MJSON::PP -e '
  my $url = "$ENV{KEYCLOAK_INTERNAL_URL}/realms/$ENV{KEYCLOAK_REALM}";
  for my $try (1 .. 60) {
    my $r = HTTP::Tiny->new(timeout => 5)->get($url);
    if ($r->{success}) {
      my $key = decode_json($r->{content})->{public_key} or die "sin public_key en $url\n";
      my @lines = ($key =~ /(.{1,64})/g);
      print join("\\n", "-----BEGIN PUBLIC KEY-----", @lines, "-----END PUBLIC KEY-----");
      exit 0;
    }
    print STDERR "{\"level\":\"warn\",\"message\":\"esperando a Keycloak ($try): $r->{status}\"}\n";
    sleep 2;
  }
  die "no se pudo obtener la clave pública de $url\n";
')"
export KEYCLOAK_PUBLIC_KEY_PEM

# CA local (make certs) con la que Kong valida el certificado HTTPS de cada servicio; con "\n"
# escapados para la cadena YAML.
TECHSTORE_CA_PEM="$(perl -0pe 's/\s+\z//; s/\n/\\n/g' /etc/techstore/tls/ca.crt)"
export TECHSTORE_CA_PEM
echo '{"level":"info","message":"clave pública RS256 del realm cargada desde Keycloak"}'

perl -pe 's/\$\{(\w+)\}/exists $ENV{$1} ? $ENV{$1} : die "Variable no definida: $1\n"/ge' \
  /kong/kong.yml > /tmp/kong.yml
export KONG_DECLARATIVE_CONFIG=/tmp/kong.yml
exec /docker-entrypoint.sh kong docker-start
