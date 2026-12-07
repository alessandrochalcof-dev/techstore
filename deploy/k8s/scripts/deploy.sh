#!/usr/bin/env bash
# Despliega TechStore en el clúster: cert-manager y su emisor, Secrets generados y los
# manifiestos del overlay con el tag del último `make k8s-build`. Idempotente.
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

  if secret_exists "$DATA_NS" redis-credentials; then
    log "Secret redis-credentials: se conserva"
  else
    local REDIS_PASSWORD
    REDIS_PASSWORD="$(random_secret)"
    render "$tpl/redis-credentials.yaml.tpl" REDIS_PASSWORD | k apply -f - >/dev/null
    log "Secret redis-credentials: generado"
  fi
}

# --- Manifiestos: overlay + tag de las imágenes --------------------------------------------
apply_manifests() {
  local dir=deploy/k8s/.build/deploy name
  mkdir -p "$dir"
  {
    echo "# Generado por deploy.sh: overlay $OVERLAY con el tag del último build."
    echo "apiVersion: kustomize.config.k8s.io/v1beta1"
    echo "kind: Kustomization"
    echo "resources:"
    echo "  - ../../overlays/$OVERLAY"
    echo "images:"
    for name in "${IMAGES[@]}"; do
      echo "  - name: techstore/$name"
      echo "    newTag: $IMAGE_TAG"
    done
  } >"$dir/kustomization.yaml"

  # Un Job terminado no admite cambios: se recrean en cada despliegue (son idempotentes).
  k -n "$DATA_NS" delete job -l techstore.dev/component=migration --ignore-not-found >/dev/null
  log "aplicando overlay $OVERLAY con imágenes $IMAGE_TAG"
  k apply -k "$dir" | sed 's/^/  /'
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
  k -n "$DATA_NS" wait --for=condition=Ready certificate --all --timeout=180s >/dev/null
  local sts
  for sts in postgres rabbitmq redis; do
    unstick_statefulset "$sts"
    log "esperando a $sts"
    k -n "$DATA_NS" rollout status "statefulset/$sts" --timeout=300s >/dev/null
  done
  log "esperando a los Jobs de migración"
  k -n "$DATA_NS" wait --for=condition=complete job -l techstore.dev/component=migration --timeout=300s >/dev/null ||
    { k -n "$DATA_NS" get pods; die "las migraciones no terminaron: kubectl -n $DATA_NS logs job/<nombre>"; }
  k -n "$DATA_NS" get pods,jobs,pvc
}

install_cert_manager
apply_namespaces_and_ca
ensure_secrets
apply_manifests
wait_ready
log "listo. Comprobación de TLS y topología: make k8s-data-test"
