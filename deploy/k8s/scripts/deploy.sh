#!/usr/bin/env bash
# Despliega TechStore en el clúster: cert-manager y su emisor, ajustes de Traefik, Secrets
# generados y los manifiestos del overlay con el tag del último `make k8s-build` y las URLs de
# PUBLIC_HOST. Idempotente.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

need kubectl k3d helm openssl
require_cluster
[[ -d "deploy/k8s/overlays/$OVERLAY" ]] || die "overlay desconocido: $OVERLAY (dev o lite)"
[[ -f "$BUILD_ENV" ]] || die "no hay imágenes construidas: ejecuta 'make k8s-build'"
IMAGE_TAG="$(sed -n 's/^IMAGE_TAG=//p' "$BUILD_ENV")"
[[ -n "$IMAGE_TAG" ]] || die "$BUILD_ENV no tiene IMAGE_TAG: ejecuta 'make k8s-build'"

# --- Plataforma: cert-manager (Helm) y emisor con la CA de desarrollo --------------------
install_cert_manager() {
  log "cert-manager $CERT_MANAGER_VERSION (Helm)"
  helm upgrade --install cert-manager oci://quay.io/jetstack/charts/cert-manager \
    --kube-context "$CTX" --namespace cert-manager --create-namespace \
    --version "$CERT_MANAGER_VERSION" -f deploy/k8s/platform/cert-manager-values.yaml \
    --wait --timeout 5m >/dev/null

  if [[ ! -s infra/certs/ca.crt || ! -s infra/certs/ca.key ]]; then
    log "no hay CA de desarrollo: se genera con infra/certs/generate.sh"
    bash infra/certs/generate.sh >/dev/null
  fi
  # La llave de la CA viaja del disco al clúster sin pasar por la salida del script.
  k -n cert-manager create secret tls techstore-ca \
    --cert=infra/certs/ca.crt --key=infra/certs/ca.key --dry-run=client -o yaml |
    k apply -f - >/dev/null
  k apply -f deploy/k8s/platform/cluster-issuer.yaml >/dev/null
  k wait --for=condition=Ready clusterissuer/techstore-ca --timeout=120s >/dev/null
  log "ClusterIssuer techstore-ca listo"
}

# --- Traefik de k3s: entrypoint de Keycloak, redirección a HTTPS y recursos -----------------
configure_traefik() {
  local before after
  before="$(k -n kube-system get helmchartconfig traefik -o 'jsonpath={.metadata.generation}' 2>/dev/null || true)"
  render deploy/k8s/platform/traefik-config.yaml.tpl KC_PORT HTTPS_PORT | k apply -f - >/dev/null
  after="$(k -n kube-system get helmchartconfig traefik -o 'jsonpath={.metadata.generation}')"
  if [[ "$before" != "$after" ]]; then
    log "Traefik: aplicando la configuración (entrypoint keycloak :$KC_PORT, HTTP → HTTPS)"
  fi
  # k3s reinstala el chart de forma asíncrona: se espera a que el Service publique el puerto.
  local start=$SECONDS
  until k -n kube-system get svc traefik -o 'jsonpath={.spec.ports[*].port}' 2>/dev/null | grep -qw "$KC_PORT"; do
    ((SECONDS - start < 240)) || die "Traefik no publicó el puerto $KC_PORT"
    sleep 3
  done
  k -n kube-system rollout status deployment/traefik --timeout=240s >/dev/null
  log "Traefik listo (80 → HTTPS, 443 y $KC_PORT)"
}

# --- Namespaces y CA pública en cada uno ---------------------------------------------------
apply_namespaces_and_ca() {
  k apply -f deploy/k8s/base/namespaces.yaml >/dev/null
  local ns
  for ns in "${TECHSTORE_NAMESPACES[@]}"; do
    k -n "$ns" create configmap techstore-ca --from-file=ca.crt=infra/certs/ca.crt \
      --dry-run=client -o yaml | k apply -f - >/dev/null
  done
  log "ConfigMap techstore-ca (certificado público de la CA) en ${#TECHSTORE_NAMESPACES[@]} namespaces"
}

# --- Secrets: se generan una sola vez; si ya existen, se conservan -------------------------
random_secret() { openssl rand -hex 24; }

# Sustituye ${VAR} en una plantilla por el valor de la variable de shell del mismo nombre.
render() { # render <plantilla> VAR…
  local content var
  content="$(<"$1")"
  shift
  for var in "$@"; do content="${content//\$\{$var\}/${!var}}"; done
  printf '%s\n' "$content"
}

secret_exists() { k -n "$1" get secret "$2" >/dev/null 2>&1; }

# Copia un Secret a otro namespace (mismo nombre y datos), sin pasar por disco ni por la salida.
mirror_secret() { # mirror_secret <ns origen> <nombre> <ns destino>
  local tpl='apiVersion: v1{{"\n"}}kind: Secret{{"\n"}}metadata:{{"\n"}}  name: {{.metadata.name}}{{"\n"}}  namespace: '"$3"'{{"\n"}}  labels:{{"\n"}}    app.kubernetes.io/part-of: techstore{{"\n"}}type: {{.type}}{{"\n"}}data:{{"\n"}}{{range $k, $v := .data}}  {{$k}}: {{$v}}{{"\n"}}{{end}}'
  k -n "$1" get secret "$2" -o "go-template=$tpl" | k apply -f - >/dev/null
}

# Hash de RabbitMQ: base64(sal de 4 bytes + SHA-256(sal + contraseña)).
rabbitmq_hash() {
  local salt_hex digest_hex
  salt_hex="$(openssl rand -hex 4)"
  digest_hex="$({ printf '%b' "$(sed 's/../\\x&/g' <<<"$salt_hex")"; printf '%s' "$1"; } | openssl dgst -sha256 -hex | sed 's/^.* //')"
  printf '%b' "$(sed 's/../\\x&/g' <<<"$salt_hex$digest_hex")" | openssl base64 -A
}

ensure_secrets() {
  local tpl=deploy/k8s/secrets
  if secret_exists "$DATA_NS" postgres-credentials; then
    log "Secret postgres-credentials: se conserva"
  else
    local POSTGRES_USER=techstore POSTGRES_PASSWORD
    POSTGRES_PASSWORD="$(random_secret)"
    render "$tpl/postgres-credentials.yaml.tpl" POSTGRES_USER POSTGRES_PASSWORD | k apply -f - >/dev/null
    log "Secret postgres-credentials: generado"
  fi

  if secret_exists "$DATA_NS" rabbitmq-credentials && secret_exists "$DATA_NS" rabbitmq-definitions-users; then
    log "Secrets de RabbitMQ: se conservan"
  else
    local RABBITMQ_USER=techstore RABBITMQ_PASSWORD RABBITMQ_PASSWORD_HASH
    # Si solo falta el Secret de definiciones, se recalcula con la contraseña existente.
    if secret_exists "$DATA_NS" rabbitmq-credentials; then
      RABBITMQ_USER="$(secret_value "$DATA_NS" rabbitmq-credentials RABBITMQ_USER)"
      RABBITMQ_PASSWORD="$(secret_value "$DATA_NS" rabbitmq-credentials RABBITMQ_PASSWORD)"
    else
      RABBITMQ_PASSWORD="$(random_secret)"
    fi
    RABBITMQ_PASSWORD_HASH="$(rabbitmq_hash "$RABBITMQ_PASSWORD")"
    render "$tpl/rabbitmq-credentials.yaml.tpl" RABBITMQ_USER RABBITMQ_PASSWORD RABBITMQ_PASSWORD_HASH |
      k apply -f - >/dev/null
    log "Secrets de RabbitMQ: generados"
  fi

  # Keycloak usa el mismo usuario de PostgreSQL: el Secret se copia a su namespace.
  mirror_secret "$DATA_NS" postgres-credentials techstore-identity

  if secret_exists techstore-identity keycloak-credentials && secret_exists techstore-identity keycloak-realm-secrets; then
    log "Secrets de Keycloak: se conservan"
  else
    # Identidades de demostración: las de .env si existen (las usan las pruebas y la app móvil).
    local KEYCLOAK_ADMIN="${KEYCLOAK_ADMIN:-admin}"
    local KEYCLOAK_ADMIN_PASSWORD="${KEYCLOAK_ADMIN_PASSWORD:-$(random_secret)}"
    local ADMIN_EMAIL="${ADMIN_EMAIL:-admin@techstore.dev}"
    local ADMIN_PASSWORD="${ADMIN_PASSWORD:-$(random_secret)}"
    local CUSTOMER_EMAIL="${CUSTOMER_EMAIL:-cliente@techstore.dev}"
    local CUSTOMER_PASSWORD="${CUSTOMER_PASSWORD:-$(random_secret)}"
    local KEYCLOAK_TESTS_CLIENT_SECRET="${KEYCLOAK_TESTS_CLIENT_SECRET:-$(random_secret)}"
    local GOOGLE_LOGIN_ENABLED="${GOOGLE_LOGIN_ENABLED:-false}"
    local GOOGLE_CLIENT_ID="${GOOGLE_CLIENT_ID:-}" GOOGLE_CLIENT_SECRET="${GOOGLE_CLIENT_SECRET:-}"
    render "$tpl/keycloak-credentials.yaml.tpl" KEYCLOAK_ADMIN KEYCLOAK_ADMIN_PASSWORD ADMIN_EMAIL \
      ADMIN_PASSWORD CUSTOMER_EMAIL CUSTOMER_PASSWORD KEYCLOAK_TESTS_CLIENT_SECRET \
      GOOGLE_LOGIN_ENABLED GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET | k apply -f - >/dev/null
    log "Secrets de Keycloak: generados"
  fi

  if secret_exists "$DATA_NS" redis-credentials; then
    log "Secret redis-credentials: se conserva"
  else
    local REDIS_PASSWORD
    REDIS_PASSWORD="$(random_secret)"
    render "$tpl/redis-credentials.yaml.tpl" REDIS_PASSWORD | k apply -f - >/dev/null
    log "Secret redis-credentials: generado"
  fi

  # Los servicios (techstore-apps) usan las mismas credenciales de la capa de datos.
  local name
  for name in postgres-credentials rabbitmq-credentials redis-credentials; do
    mirror_secret "$DATA_NS" "$name" techstore-apps
  done
  log "credenciales de datos copiadas a techstore-apps"
}

# --- Observabilidad: kube-prometheus-stack (Helm) y reglas de alerta de Compose ------------
install_monitoring() {
  if secret_exists monitoring grafana-admin; then
    log "Secret grafana-admin: se conserva"
  else
    local GRAFANA_ADMIN_USER="${GRAFANA_ADMIN_USER:-admin}"
    local GRAFANA_ADMIN_PASSWORD="${GRAFANA_ADMIN_PASSWORD:-$(random_secret)}"
    render deploy/k8s/secrets/grafana-admin.yaml.tpl GRAFANA_ADMIN_USER GRAFANA_ADMIN_PASSWORD | k apply -f - >/dev/null
    log "Secret grafana-admin: generado"
  fi
  # Un despliegue interrumpido deja el release bloqueado en pending-*: se retira y se reinstala
  # (no guarda datos: las métricas viven 6 h en un emptyDir).
  if helm status kps --kube-context "$CTX" --namespace monitoring -o json 2>/dev/null | grep -q '"status":"pending-'; then
    log "release kps a medias (pending): se desinstala antes de reinstalar"
    helm uninstall kps --kube-context "$CTX" --namespace monitoring --wait >/dev/null
  fi
  log "kube-prometheus-stack $KPS_CHART_VERSION (Helm): Prometheus, Alertmanager y Grafana"
  helm upgrade --install kps oci://ghcr.io/prometheus-community/charts/kube-prometheus-stack \
    --kube-context "$CTX" --namespace monitoring --version "$KPS_CHART_VERSION" \
    -f deploy/k8s/platform/kube-prometheus-stack-values.yaml --wait --timeout 10m >/dev/null
}

# Las reglas de Compose (infra/prometheus/rules/*.yml) pasan a ser PrometheusRule tal cual: el
# contenido de cada fichero (`groups:`) es el `spec` del recurso. Una sola fuente para los dos.
render_prometheus_rules() { # render_prometheus_rules <fichero de salida>
  local file name
  : >"$1"
  for file in infra/prometheus/rules/*.yml; do
    name="$(basename "$file" .yml)"
    {
      echo "---"
      echo "# Generado desde $file por deploy.sh."
      echo "apiVersion: monitoring.coreos.com/v1"
      echo "kind: PrometheusRule"
      echo "metadata:"
      echo "  name: techstore-$name"
      echo "  namespace: monitoring"
      echo "spec:"
      sed 's/^/  /' "$file"
    } >>"$1"
  done
}

# --- Manifiestos: overlay + tag de las imágenes --------------------------------------------
apply_manifests() {
  local dir=deploy/k8s/.build/deploy name ns
  mkdir -p "$dir"
  {
    echo "# Generado por deploy.sh: overlay $OVERLAY con el tag del último build."
    echo "apiVersion: kustomize.config.k8s.io/v1beta1"
    echo "kind: Kustomization"
    echo "resources:"
    echo "  - ../../overlays/$OVERLAY"
    if [[ "$OBSERVABILITY" == true ]]; then
      echo "  - prometheus-rules.yaml"
      # En dev el overlay ya lo incluye; en lite se añade aquí.
      if [[ "$OVERLAY" != dev ]]; then
        echo "components:"
        echo "  - ../../components/observability"
      fi
    fi
    echo "images:"
    for name in "${IMAGES[@]}"; do
      echo "  - name: techstore/$name"
      echo "    newTag: $IMAGE_TAG"
    done
    # URLs públicas según PUBLIC_HOST y los puertos (sustituyen a los valores por defecto).
    echo "configMapGenerator:"
    for ns in techstore-edge techstore-apps techstore-identity; do
      echo "  - name: techstore-public"
      echo "    namespace: $ns"
      echo "    behavior: merge"
      echo "    literals:"
      echo "      - PUBLIC_URL=$K8S_PUBLIC_URL"
      echo "      - KEYCLOAK_PUBLIC_URL=$K8S_KEYCLOAK_URL"
      echo "      - KEYCLOAK_ISSUER=$K8S_KEYCLOAK_URL/realms/techstore"
    done
    # PUBLIC_HOST en los SAN de todos los certificados (localhost y 127.0.0.1 ya están).
    if [[ "$BIND_ADDR" != 127.0.0.1 ]]; then
      local field=dnsNames
      [[ "$PUBLIC_HOST" =~ ^[0-9.]+$ || "$PUBLIC_HOST" == *:* ]] && field=ipAddresses
      echo "patches:"
      echo "  - target:"
      echo "      kind: Certificate"
      echo "    patch: |-"
      echo "      - op: add"
      echo "        path: /spec/$field/-"
      echo "        value: $PUBLIC_HOST"
    fi
  } >"$dir/kustomization.yaml"
  if [[ "$OBSERVABILITY" == true ]]; then render_prometheus_rules "$dir/prometheus-rules.yaml"; fi

  # Un Job terminado no admite cambios: se recrean en cada despliegue (son idempotentes).
  for ns in "${TECHSTORE_NAMESPACES[@]}"; do
    k -n "$ns" delete job -l techstore.dev/run-on-deploy=true --ignore-not-found >/dev/null
  done
  log "aplicando overlay $OVERLAY con imágenes $IMAGE_TAG para $K8S_PUBLIC_URL"
  # Los ConfigMaps se generan desde gateway/ e infra/ (fuera de deploy/k8s): de ahí el restrictor.
  kubectl kustomize --load-restrictor LoadRestrictionsNone "$dir" | k apply -f - | grep -v ' unchanged$' | sed 's/^/  /' || true
}

# Un StatefulSet no reemplaza un pod que nunca llegó a Ready aunque su plantilla haya cambiado
# (limitación conocida de Kubernetes): si el pod está roto y es de una revisión anterior, se borra
# para que se recree con la nueva. Los datos están en el PVC, no en el pod.
unstick_statefulset() {
  local sts=$1 pod="$1-0" current wanted ready
  current="$(k -n "$DATA_NS" get pod "$pod" -o 'jsonpath={.metadata.labels.controller-revision-hash}' 2>/dev/null || true)"
  wanted="$(k -n "$DATA_NS" get statefulset "$sts" -o 'jsonpath={.status.updateRevision}')"
  ready="$(k -n "$DATA_NS" get pod "$pod" -o 'jsonpath={.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null || true)"
  if [[ -n "$current" && "$current" != "$wanted" && "$ready" != True ]]; then
    log "$pod no está Ready y es de una revisión anterior: se recrea"
    k -n "$DATA_NS" delete pod "$pod" >/dev/null
  fi
}

wait_ready() {
  log "esperando certificados"
  k wait --for=condition=Ready certificate --all --all-namespaces --timeout=180s >/dev/null
  local sts
  for sts in postgres rabbitmq redis; do
    unstick_statefulset "$sts"
    log "esperando a $sts"
    k -n "$DATA_NS" rollout status "statefulset/$sts" --timeout=300s >/dev/null
  done
  log "esperando a los Jobs de migración"
  k -n "$DATA_NS" wait --for=condition=complete job -l techstore.dev/component=migration --timeout=300s >/dev/null ||
    { k -n "$DATA_NS" get pods; die "las migraciones no terminaron: kubectl -n $DATA_NS logs job/<nombre>"; }
  log "esperando a Keycloak (el primer arranque importa el realm y tarda unos minutos)"
  k -n techstore-identity rollout status deployment/keycloak --timeout=600s >/dev/null
  log "esperando al Job kong-config (clave pública del realm → configuración de Kong)"
  k -n techstore-apps wait --for=condition=complete job/kong-config --timeout=300s >/dev/null ||
    die "kong-config no terminó: kubectl -n techstore-apps logs job/kong-config --all-containers"
  # Orden de dependencias: Catalog e Inventory, luego los que los llaman, y al final la entrada.
  local name
  for name in catalog inventory payment notification order; do
    log "esperando a $name"
    k -n techstore-apps rollout status "deployment/$name" --timeout=300s >/dev/null ||
      { k -n techstore-apps get pods; die "$name no quedó listo: kubectl -n techstore-apps logs deployment/$name"; }
  done
  log "esperando a los datos de demostración (productos y stock)"
  k -n techstore-apps wait --for=condition=complete job -l techstore.dev/component=seed --timeout=300s >/dev/null ||
    die "el seed no terminó: kubectl -n techstore-apps logs job/seed-catalog (o job/seed-inventory)"
  log "esperando a los frontends, a Kong y al WAF"
  for name in shell mfe-catalog mfe-cart mfe-orders kong; do
    k -n techstore-apps rollout status "deployment/$name" --timeout=300s >/dev/null
  done
  k -n techstore-edge rollout status deployment/waf --timeout=300s >/dev/null
  if [[ "$OBSERVABILITY" == true ]]; then
    log "esperando a los exporters, alert-logger, Prometheus, Alertmanager y Grafana"
    k -n "$DATA_NS" rollout status deployment/postgres-exporter deployment/redis-exporter --timeout=180s >/dev/null
    k -n techstore-edge rollout status deployment/waf-log-exporter --timeout=180s >/dev/null
    k -n monitoring rollout status deployment/alert-logger deployment/kps-grafana --timeout=300s >/dev/null
    k -n monitoring rollout status statefulset/prometheus-kps-prometheus statefulset/alertmanager-kps-alertmanager --timeout=300s >/dev/null
  fi
  local ns
  for ns in techstore-data techstore-identity techstore-apps techstore-edge monitoring; do
    k -n "$ns" get pods --no-headers | sed "s/^/  $ns  /"
  done
}

install_cert_manager
configure_traefik
apply_namespaces_and_ca
ensure_secrets
if [[ "$OBSERVABILITY" == true ]]; then install_monitoring; else log "observabilidad desactivada (overlay $OVERLAY; K8S_OBSERVABILITY=true la activa)"; fi
apply_manifests
wait_ready
log "listo: $K8S_PUBLIC_URL · Keycloak: $K8S_KEYCLOAK_URL"
log "comprobaciones: make k8s-test (humo y Playwright), make k8s-data-test y make k8s-edge-test"
