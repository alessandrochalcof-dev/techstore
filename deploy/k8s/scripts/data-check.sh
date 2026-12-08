#!/usr/bin/env bash
# Comprueba la capa de datos desde un cliente dentro del clúster: TLS verificado contra la CA,
# rechazo con una CA ajena y sin TLS, bases y migraciones, topología de RabbitMQ y Redis.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need kubectl k3d
require_cluster
NS="$DATA_NS"
CA=/etc/techstore/tls/ca.crt
WRONG_CA=/work/otra-ca.crt
FAILED=0

cleanup() { k delete -f deploy/k8s/tests/data/tls-client.yaml --ignore-not-found --wait=false >/dev/null 2>&1 || true; }
trap cleanup EXIT

ok() { log "OK    $1"; }
fail() { log "FALLO $1"; FAILED=1; }
# check <descripción> <comando…>: debe terminar bien. reject: debe fallar.
check() { local what=$1; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else fail "$what"; fi; }
reject() { local what=$1; shift; if "$@" >/dev/null 2>&1; then fail "$what"; else ok "$what"; fi; }

psql_c() { k -n "$NS" exec tls-client -c psql -- psql -v ON_ERROR_STOP=1 -tA "$@"; }
ossl() { k -n "$NS" exec tls-client -c openssl -- sh -c "$1"; }
conn() { printf 'host=postgres dbname=%s sslmode=%s sslrootcert=%s connect_timeout=5' "$1" "$2" "$3"; }

log "pods y Jobs de $NS"
check "postgres, rabbitmq y redis Ready" k -n "$NS" wait --for=condition=Ready pod/postgres-0 pod/rabbitmq-0 pod/redis-0 --timeout=120s
check "4 Jobs de migración completados" k -n "$NS" wait --for=condition=complete job -l techstore.dev/component=migration --timeout=120s
[[ "$(k -n "$NS" get job -l techstore.dev/component=migration --no-headers | wc -l)" -eq 4 ]] || fail "se esperaban 4 Jobs de migración"

cleanup
k -n "$NS" wait --for=delete pod/tls-client --timeout=60s >/dev/null 2>&1 || true
k apply -f deploy/k8s/tests/data/tls-client.yaml >/dev/null
k -n "$NS" wait --for=condition=Ready pod/tls-client --timeout=180s >/dev/null
# Una CA distinta, con el mismo nombre que la real: un cliente que confía solo en ella no debe
# aceptar los certificados del clúster.
ossl "openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/O=TechStore Dev/CN=TechStore Dev CA' -keyout /work/otra-ca.key -out $WRONG_CA 2>/dev/null"

log "PostgreSQL"
check "TLS verificado (sslmode=verify-full con la CA de TechStore)" psql_c "$(conn postgres verify-full "$CA")" -c 'select 1'
tls_info="$(psql_c "$(conn postgres verify-full "$CA")" -c "select version || ' ' || cipher from pg_stat_ssl where pid = pg_backend_pid() and ssl" 2>/dev/null || true)"
[[ "$tls_info" == TLSv1.* ]] && ok "la sesión va cifrada ($tls_info)" || fail "la sesión no reporta TLS"
reject "rechazado con una CA ajena (verify-full)" psql_c "$(conn postgres verify-full "$WRONG_CA")" -c 'select 1'
reject "rechazado sin TLS (sslmode=disable; pg_hba: hostnossl reject)" psql_c "$(conn postgres disable "$CA")" -c 'select 1'
reject "rechazado con contraseña incorrecta" k -n "$NS" exec tls-client -c psql -- env PGPASSWORD=incorrecta psql "$(conn postgres verify-full "$CA")" -c 'select 1'
dbs="$(psql_c "$(conn postgres verify-full "$CA")" -c "select string_agg(datname, ' ' order by datname) from pg_database where datname like '%\_db'" 2>/dev/null || true)"
[[ "$dbs" == "catalog_db inventory_db keycloak_db orders_db payments_db" ]] && ok "bases: $dbs" || fail "bases inesperadas: '$dbs'"
for pair in catalog_db:schema_migrations inventory_db:schema_migrations orders_db:migrations payments_db:migrations; do
  db=${pair%%:*} table=${pair##*:}
  n="$(psql_c "$(conn "$db" verify-full "$CA")" -c "select count(*) from $table" 2>/dev/null || echo 0)"
  [[ "$n" -ge 1 ]] && ok "$db: migraciones registradas en $table ($n)" || fail "$db: sin migraciones en $table"
done

log "RabbitMQ"
s_client="openssl s_client -connect rabbitmq:5671 -verify_return_error -verify_hostname rabbitmq </dev/null"
check "TLS verificado en amqps 5671 (cadena y nombre del host)" ossl "$s_client -CAfile $CA"
reject "rechazado con una CA ajena" ossl "$s_client -CAfile $WRONG_CA"
reject "sin listener AMQP en claro (5672 cerrado)" ossl "nc -z -w 3 rabbitmq-headless 5672"
check "métricas de Prometheus por HTTPS (15691)" ossl "(printf 'GET /metrics HTTP/1.0\r\nHost: rabbitmq\r\n\r\n'; sleep 3) | openssl s_client -quiet -connect rabbitmq:15691 -CAfile $CA -verify_return_error -verify_hostname rabbitmq 2>/dev/null | grep -q '^rabbitmq_'"
reject "sin métricas en claro (15692 cerrado)" ossl "nc -z -w 3 rabbitmq-headless 15692"
rmq() { k -n "$NS" exec rabbitmq-0 -- "$@"; }
exchange="$(rmq rabbitmqctl -q list_exchanges name type durable 2>/dev/null | awk '$1 == "techstore.events" {print $2, $3}')"
[[ "$exchange" == "topic true" ]] && ok "exchange techstore.events (topic, durable)" || fail "exchange techstore.events: '$exchange'"
queues="$(rmq rabbitmqctl -q list_queues name durable 2>/dev/null || true)"
total="$(awk '$2 == "true"' <<<"$queues" | wc -l)"
dlqs="$(grep -c '\.dlq' <<<"$queues" || true)"
retries="$(grep -c '\.retry\.' <<<"$queues" || true)"
[[ "$total" -eq 45 && "$dlqs" -eq 9 && "$retries" -eq 27 ]] && ok "45 colas durables: 9 de trabajo, 9 DLQ y 27 de reintento" ||
  fail "colas: $total durables, $dlqs DLQ, $retries de reintento"
# Sin las colas efímeras `amq.gen-*` que cada réplica de Notification crea para el SSE.
bindings="$(rmq rabbitmqctl -q list_bindings source_name destination_name 2>/dev/null | grep '^techstore.events' | grep -vc 'amq\.gen-' || true)"
[[ "$bindings" -eq 11 ]] && ok "11 bindings declarativos al exchange" || fail "bindings: $bindings"
reject "no existe el usuario guest" rmq rabbitmqctl -q authenticate_user guest guest
# La contraseña viaja por stdin, no por argumentos ni por la salida.
rmq_user="$(secret_value "$NS" rabbitmq-credentials RABBITMQ_USER)"
if secret_value "$NS" rabbitmq-credentials RABBITMQ_PASSWORD |
  k -n "$NS" exec -i rabbitmq-0 -- sh -c "read -r p; rabbitmqctl -q authenticate_user '$rmq_user' \"\$p\"" >/dev/null 2>&1; then
  ok "el usuario generado se autentica"
else
  fail "el usuario generado no se autentica"
fi

log "Redis"
check "responde con la contraseña del Secret" k -n "$NS" exec redis-0 -- sh -c 'redis-cli ping | grep -q PONG'
reject "rechazado sin contraseña" k -n "$NS" exec redis-0 -- sh -c 'REDISCLI_AUTH= redis-cli ping | grep -q PONG'
check "persistencia AOF activa" k -n "$NS" exec redis-0 -- sh -c 'redis-cli config get appendonly | grep -q yes'

[[ "$FAILED" -eq 0 ]] || die "hay comprobaciones fallidas"
log "capa de datos correcta"
