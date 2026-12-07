# Plantilla: `make k8s-deploy` sustituye ${…} por valores generados y la aplica desde memoria.
# rabbitmq-credentials lo usan los clientes; rabbitmq-definitions-users lo importa el broker al
# arrancar y solo contiene el hash de la contraseña (SHA-256 con sal, formato de RabbitMQ).
apiVersion: v1
kind: Secret
metadata:
  name: rabbitmq-credentials
  namespace: techstore-data
  labels:
    app.kubernetes.io/part-of: techstore
type: Opaque
stringData:
  RABBITMQ_USER: '${RABBITMQ_USER}'
  RABBITMQ_PASSWORD: '${RABBITMQ_PASSWORD}'
---
apiVersion: v1
kind: Secret
metadata:
  name: rabbitmq-definitions-users
  namespace: techstore-data
  labels:
    app.kubernetes.io/part-of: techstore
type: Opaque
stringData:
  00-users.json: |
    {
      "vhosts": [{ "name": "/" }],
      "users": [
        {
          "name": "${RABBITMQ_USER}",
          "password_hash": "${RABBITMQ_PASSWORD_HASH}",
          "hashing_algorithm": "rabbit_password_hashing_sha256",
          "tags": ["administrator"]
        }
      ],
      "permissions": [
        { "user": "${RABBITMQ_USER}", "vhost": "/", "configure": ".*", "write": ".*", "read": ".*" }
      ]
    }
