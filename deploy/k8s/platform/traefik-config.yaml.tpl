# Ajustes del Traefik que trae k3s (HelmChartConfig; lo aplica `make k8s-deploy`):
# - entrypoint `keycloak`, publicado en el puerto público de Keycloak;
# - redirección permanente de HTTP a HTTPS en el entrypoint web;
# - requests y limits.
apiVersion: helm.cattle.io/v1
kind: HelmChartConfig
metadata:
  name: traefik
  namespace: kube-system
spec:
  valuesContent: |-
    ports:
      keycloak:
        port: 8180
        exposedPort: ${KC_PORT}
        expose:
          default: true
        protocol: TCP
    additionalArguments:
      - --entryPoints.web.http.redirections.entryPoint.to=:${HTTPS_PORT}
      - --entryPoints.web.http.redirections.entryPoint.scheme=https
      - --entryPoints.web.http.redirections.entryPoint.permanent=true
    resources:
      requests:
        cpu: 100m
        memory: 96Mi
      limits:
        cpu: "1"
        memory: 256Mi
