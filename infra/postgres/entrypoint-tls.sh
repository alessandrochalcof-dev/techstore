#!/bin/sh
# PostgreSQL exige que la llave privada sea del usuario postgres y no legible por otros:
# se copia desde el montaje (solo lectura) con esos permisos y se arranca con TLS obligatorio.
set -eu
install -d -o postgres -g postgres -m 700 /var/lib/postgresql/tls
install -o postgres -g postgres -m 600 /certs/tls.key /var/lib/postgresql/tls/tls.key
install -o postgres -g postgres -m 644 /certs/tls.crt /var/lib/postgresql/tls/tls.crt
exec docker-entrypoint.sh postgres \
  -c ssl=on \
  -c ssl_min_protocol_version=TLSv1.2 \
  -c ssl_cert_file=/var/lib/postgresql/tls/tls.crt \
  -c ssl_key_file=/var/lib/postgresql/tls/tls.key \
  -c hba_file=/etc/postgresql/pg_hba.conf
