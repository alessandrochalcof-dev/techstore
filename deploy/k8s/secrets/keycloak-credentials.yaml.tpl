# Plantilla: `make k8s-deploy` sustituye ${…} y la aplica desde memoria. Los valores salen de
# .env si están definidos (son las identidades de demostración que usan las pruebas y la app);
# si no, se generan.
apiVersion: v1
kind: Secret
metadata:
  name: keycloak-credentials
  namespace: techstore-identity
  labels:
    app.kubernetes.io/part-of: techstore
type: Opaque
stringData:
  KEYCLOAK_ADMIN: '${KEYCLOAK_ADMIN}'
  KEYCLOAK_ADMIN_PASSWORD: '${KEYCLOAK_ADMIN_PASSWORD}'
---
# Marcadores del realm importado (usuarios de prueba, cliente de pruebas y login con Google).
apiVersion: v1
kind: Secret
metadata:
  name: keycloak-realm-secrets
  namespace: techstore-identity
  labels:
    app.kubernetes.io/part-of: techstore
type: Opaque
stringData:
  ADMIN_EMAIL: '${ADMIN_EMAIL}'
  ADMIN_PASSWORD: '${ADMIN_PASSWORD}'
  CUSTOMER_EMAIL: '${CUSTOMER_EMAIL}'
  CUSTOMER_PASSWORD: '${CUSTOMER_PASSWORD}'
  KEYCLOAK_TESTS_CLIENT_SECRET: '${KEYCLOAK_TESTS_CLIENT_SECRET}'
  GOOGLE_LOGIN_ENABLED: '${GOOGLE_LOGIN_ENABLED}'
  GOOGLE_CLIENT_ID: '${GOOGLE_CLIENT_ID}'
  GOOGLE_CLIENT_SECRET: '${GOOGLE_CLIENT_SECRET}'
