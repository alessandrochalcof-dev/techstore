# Plantilla: `make k8s-deploy` sustituye ${…} por valores generados y la aplica desde memoria.
# El Secret real nunca se guarda en disco ni en el repo.
apiVersion: v1
kind: Secret
metadata:
  name: postgres-credentials
  namespace: techstore-data
  labels:
    app.kubernetes.io/part-of: techstore
type: Opaque
stringData:
  POSTGRES_USER: '${POSTGRES_USER}'
  POSTGRES_PASSWORD: '${POSTGRES_PASSWORD}'
