# Plantilla: `make k8s-deploy` sustituye ${…} por valores generados y la aplica desde memoria.
apiVersion: v1
kind: Secret
metadata:
  name: redis-credentials
  namespace: techstore-data
  labels:
    app.kubernetes.io/part-of: techstore
type: Opaque
stringData:
  REDIS_PASSWORD: '${REDIS_PASSWORD}'
