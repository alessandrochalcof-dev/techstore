# Plantilla: `make k8s-deploy` sustituye ${…} por valores generados y la aplica desde memoria.
apiVersion: v1
kind: Secret
metadata:
  name: grafana-admin
  namespace: monitoring
  labels:
    app.kubernetes.io/part-of: techstore
type: Opaque
stringData:
  admin-user: '${GRAFANA_ADMIN_USER}'
  admin-password: '${GRAFANA_ADMIN_PASSWORD}'
