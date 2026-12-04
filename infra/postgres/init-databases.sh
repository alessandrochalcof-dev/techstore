#!/bin/sh
# Crea una base de datos por servicio (solo se ejecuta con el volumen vacío).
set -eu
for db in keycloak_db catalog_db orders_db inventory_db payments_db; do
  echo "Creando base $db"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
    -c "CREATE DATABASE $db OWNER \"$POSTGRES_USER\";"
done
