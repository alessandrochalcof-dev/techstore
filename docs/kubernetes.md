# Kubernetes (k3d)

Docker Compose sigue siendo el entorno de desarrollo; Kubernetes es el destino de despliegue.
Este documento cubre el clúster local, la estructura de manifiestos y las imágenes. Los
capa de datos y mensajería. Los demás componentes se añaden en los pasos siguientes.

## Requisitos

| Herramienta    | Versión probada | Notas                                                                      |
| -------------- | --------------- | -------------------------------------------------------------------------- |
| Docker Desktop | 29.8 (WSL2)     | ~11,5 GiB asignados: alcanza para `dev` (≈ 6–7 GiB) y `lite` (≈ 3,5 GiB)   |
| k3d            | 5.9.0           | `winget install k3d.k3d`                                                   |
| kubectl        | 1.36            | Kustomize integrado (`kubectl kustomize`, `kubectl apply -k`)              |
| Helm           | 4.3             | `winget install Helm.Helm`; solo para cert-manager y kube-prometheus-stack |
| make y bash    | GNU Make 4.4    | `winget install ezwinports.make`; bash de MSYS2 o Git Bash                 |

Los targets llaman a scripts de bash: ejecútalos desde MSYS2 UCRT64 o Git Bash. En PowerShell,
`bash` puede resolver al de WSL, que no ve el Docker ni el `kubectl` de Windows.

Compose y el clúster publican los mismos puertos (80, 443 y 8180), así que no pueden estar
arriba a la vez: `make down` antes de `make k8s-up`. Si el puerto está ocupado, `k8s-up` se
detiene y dice qué contenedor lo usa.

## Comandos

| Comando                | Qué hace                                                                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make k8s-up`          | Crea el clúster (1 server + 2 agents), espera 3 nodos Ready y metrics-server y aplica los namespaces. Idempotente: si el clúster existe, lo arranca.                    |
| `make k8s-build`       | Construye las 9 imágenes con tag versionado y las importa en los 3 nodos.                                                                                               |
| `make k8s-deploy`      | Instala cert-manager, genera los Secrets que falten y aplica el overlay con el tag del último build. Espera a los pods de datos y a los Jobs de migración. Idempotente. |
| `make k8s-data-test`   | Comprueba la capa de datos: TLS verificado, rechazos, bases, migraciones, topología y Redis.                                                                            |
| `make k8s-status`      | Nodos, `kubectl top nodes`, pods por estado, eventos Warning e imágenes por nodo.                                                                                       |
| `make k8s-netpol-test` | Comprueba que el CNI aplica NetworkPolicies.                                                                                                                            |
| `make k8s-down`        | Elimina el clúster y sus volúmenes.                                                                                                                                     |

Variables (en `.env` o en la línea de comandos):

| Variable                                           | Por defecto                | Uso                                                 |
| -------------------------------------------------- | -------------------------- | --------------------------------------------------- |
| `PUBLIC_HOST`                                      | `localhost`                | Nombre o IP con que se llega al clúster (ver abajo) |
| `K8S_OVERLAY`                                      | `dev`                      | Overlay de Kustomize: `dev` o `lite`                |
| `WAF_HTTP_PORT`, `WAF_HTTPS_PORT`, `KEYCLOAK_PORT` | `80`, `443`, `8180`        | Puertos públicos, los mismos que en Compose         |
| `IMAGE_TAG`                                        | `<versión>-<commit>`       | Fuerza el tag de `k8s-build`                        |
| `K3S_IMAGE`                                        | `rancher/k3s:v1.35.5-k3s1` | Versión de Kubernetes del clúster                   |
| `K8S_API_PORT`                                     | `6550`                     | Puerto local de la API de Kubernetes                |

`make k8s-up` deja `k3d-techstore` como contexto actual de `kubectl`. Los scripts siempre usan
ese contexto de forma explícita, así que no tocan otros clústeres.

## Clúster y puertos

```
navegador / celular
        │  PUBLIC_HOST:80, :443, :8180
        ▼
k3d-techstore-serverlb   (balanceador de k3d, único contenedor con puertos publicados)
        ▼
3 nodos: server-0, agent-0, agent-1   (ServiceLB de k3s)
        ▼
Traefik (Ingress de k3s) → WAF → Kong → servicios        Keycloak en :8180
```

El balanceador reenvía 80 y 443 a Traefik, que entregará el tráfico al WAF; el WAF sigue siendo
el único punto de entrada de la aplicación. El 8180 queda reservado para Keycloak, igual que en
Compose, para que el `iss` de los tokens no cambie entre entornos.

### PUBLIC_HOST y modo LAN

| `PUBLIC_HOST`             | Los puertos escuchan en | Quién llega                                         |
| ------------------------- | ----------------------- | --------------------------------------------------- |
| `localhost` (por defecto) | `127.0.0.1`             | Este equipo, y el celular por USB con `adb reverse` |
| IP de la laptop en la red | `0.0.0.0`               | Cualquier equipo de la red local (celular por WiFi) |

`PUBLIC_HOST` decide dos cosas: en qué interfaz se publican los puertos (al crear el clúster) y
qué URLs quedan dentro de los bundles de los frontends (al construir las imágenes). Para cambiar
de modo:

```bash
make k8s-down
PUBLIC_HOST=192.168.1.50 make k8s-up
PUBLIC_HOST=192.168.1.50 make k8s-build
```

Lo más cómodo es fijarlo en `.env`. En modo LAN, Windows puede pedir permiso de firewall para
Docker Desktop, y la IP no debe cambiar (reserva DHCP o IP fija). `k8s-up` avisa si la IP no
aparece en `ipconfig`.

## Estructura de manifiestos

```
deploy/k8s/
  base/                 namespaces
  base/data/            PostgreSQL, RabbitMQ, Redis, certificados y Jobs de migración
  platform/             valores de Helm de cert-manager y el ClusterIssuer
  secrets/              plantillas de los Secrets (sin valores)
  overlays/dev/         réplicas y observabilidad completas
  overlays/lite/        réplicas en 1, sin kube-prometheus-stack, Jaeger ni cAdvisor
  scripts/              cluster.sh, build.sh, deploy.sh, data-check.sh, netpol-check.sh, lib.sh
  tests/                manifiestos de las pruebas (netpol, data)
  VERSION               versión del despliegue (primera parte del tag de las imágenes)
```

| Namespace            | Contenido                    |
| -------------------- | ---------------------------- |
| `techstore-edge`     | WAF                          |
| `techstore-apps`     | Kong, servicios y frontends  |
| `techstore-data`     | PostgreSQL, RabbitMQ y Redis |
| `techstore-identity` | Keycloak                     |
| `monitoring`         | Observabilidad               |

Para ver lo que aplica un overlay sin tocar el clúster: `kubectl kustomize deploy/k8s/overlays/lite`.

## Imágenes

`make k8s-build` construye, con los mismos Dockerfiles que Compose, `techstore/<nombre>:<tag>`
para `catalog`, `inventory`, `order`, `payment`, `notification`, `shell`, `mfe-catalog`,
`mfe-cart` y `mfe-orders`. WAF, Kong, Keycloak y las bases usan imágenes públicas.

- **Tag**: `<deploy/k8s/VERSION>-<commit corto>`, por ejemplo `1.0.0-8e6fcf8`. Si hay cambios sin
  commitear en el código que entra en las imágenes, termina en `-dirty`. `latest` se rechaza.
- **Distribución**: `k3d image import` copia las imágenes al containerd de los 3 nodos, sin
  registro. Así un pod puede reprogramarse en cualquier nodo sin descargar nada. El script
  comprueba que cada nodo tenga las 9 imágenes con ese tag.
- **Registro del build**: el tag y las URLs usadas quedan en `deploy/k8s/.build/images.env`
  (ignorado por git); `make k8s-deploy` lo lee y fija el tag con el transformador `images` de
  Kustomize. En el repo los manifiestos llevan el tag `0.0.0-unset`, que no existe.
- Los frontends llevan `PUBLIC_HOST` dentro del bundle: si lo cambias, repite `make k8s-build`.

El primer build tarda unos 6 minutos en este equipo; los siguientes aprovechan la caché de Docker.

## metrics-server

k3s lo instala por defecto en `kube-system`. `make k8s-up` no termina hasta que
`kubectl top nodes` responde, porque el HPA depende de él.

## NetworkPolicies

k3s usa Flannel como CNI, que por sí solo no aplica NetworkPolicies; las aplica el controlador
de políticas integrado en k3s (kube-router), activo por defecto. Como un CNI que no las soporta
las acepta sin error y deja pasar todo, se comprueba con tráfico real:

```bash
make k8s-netpol-test
```

La prueba crea el namespace `netpol-test` con un servidor nginx y dos clientes, y lo borra al
terminar. Resultado en este clúster, con los tres pods en nodos distintos:

| Paso                                                 | `client-allowed` → server | `client-denied` → server |
| ---------------------------------------------------- | ------------------------- | ------------------------ |
| Sin políticas                                        | pasa                      | pasa                     |
| `default-deny.yaml` (denegar toda la entrada)        | bloqueado                 | bloqueado                |
| `allow-client.yaml` (puerto 80 desde `role=allowed`) | pasa                      | bloqueado                |

Las reglas tardan unos segundos en programarse en cada nodo, así que la prueba reintenta hasta
60 s antes de fallar.

## Certificados (cert-manager)

`make k8s-deploy` instala cert-manager con Helm (versión fijada, valores en
`deploy/k8s/platform/cert-manager-values.yaml`) y crea el ClusterIssuer `techstore-ca`, que firma
con la CA de desarrollo de `infra/certs`, la misma de Compose. Si la CA no existe, la genera con
`infra/certs/generate.sh`. La llave de la CA se carga como Secret en el namespace `cert-manager`;
su certificado público queda como ConfigMap `techstore-ca` en cada namespace de TechStore para
que los clientes validen a los servidores.

Cada componente declara un `Certificate` y recibe un Secret con `tls.crt`, `tls.key` y `ca.crt`.
Los certificados duran un año; PostgreSQL y RabbitMQ leen el suyo al arrancar, así que tras una
renovación hay que reiniciar el pod.

## Secrets

| Secret (namespace `techstore-data`) | Contenido                                                   |
| ----------------------------------- | ----------------------------------------------------------- |
| `postgres-credentials`              | Usuario y contraseña de PostgreSQL                          |
| `rabbitmq-credentials`              | Usuario y contraseña de RabbitMQ (para los clientes)        |
| `rabbitmq-definitions-users`        | Usuario con el hash de la contraseña (lo importa el broker) |
| `redis-credentials`                 | Contraseña de Redis                                         |

- Las contraseñas se generan con `openssl rand` la primera vez; en los despliegues siguientes
  se conservan, porque los datos del volumen ya dependen de ellas.
- En el repo solo hay plantillas (`deploy/k8s/secrets/*.yaml.tpl`). El script sustituye los
  marcadores en memoria y envía el resultado a `kubectl apply` por la entrada estándar: los
  valores no se escriben en disco, no van en argumentos de comandos y no aparecen en los logs.
- No se usa `.env`: las credenciales del clúster son independientes de las de Compose.
- Para rotarlas hay que recrear el volumen del componente (o el clúster con `make k8s-down`):
  PostgreSQL y RabbitMQ solo aplican el usuario inicial sobre un volumen vacío.

## Datos y mensajería

Todo vive en `techstore-data`. Cada componente es un StatefulSet de una réplica con su volumen
(`local-path`), requests y limits, sin root, sin capacidades y sin token de ServiceAccount.

| Componente | Imagen                            | Volumen | Requests → limits        | Puertos                              |
| ---------- | --------------------------------- | ------- | ------------------------ | ------------------------------------ |
| PostgreSQL | `postgres:16-alpine`              | 2Gi     | 100m/256Mi → 1 CPU/512Mi | 5432 (solo TLS)                      |
| RabbitMQ   | `rabbitmq:3.13-management-alpine` | 1Gi     | 100m/256Mi → 1 CPU/512Mi | 5671 (amqps), 15691 (métricas HTTPS) |
| Redis      | `redis:7-alpine`                  | 1Gi     | 50m/64Mi → 500m/256Mi    | 6379                                 |

Nombres de servicio: `postgres`, `rabbitmq` y `redis` dentro del namespace;
`<nombre>.techstore-data.svc.cluster.local` desde los demás. Ambas formas están en los
certificados.

- **PostgreSQL**: crea `keycloak_db`, `catalog_db`, `orders_db`, `inventory_db` y `payments_db`
  al inicializar el volumen. TLS obligatorio (`pg_hba`: `hostnossl … reject`) y contraseñas
  `scram-sha-256`. Las probes usan `pg_isready` por TCP, así que el pod no queda Ready hasta que
  las bases existen y TLS está activo.
- **RabbitMQ**: solo `amqps` (5671), sin listener en claro. El usuario, el vhost y la topología
  se importan al arrancar desde `/etc/rabbitmq/definitions`: el usuario viene del Secret y la
  topología de `base/data/rabbitmq/10-topology.json` (exchange `techstore.events`, 9 colas de
  trabajo, 9 DLQ y 27 colas de reintento, con los mismos argumentos que declaran los servicios).
  No existe el usuario `guest`. Las métricas de Prometheus solo salen por HTTPS (15691). La UI
  de gestión escucha en loopback: `kubectl -n techstore-data port-forward rabbitmq-0 15672`.
- **Redis**: con contraseña y persistencia AOF, porque además de caché guarda qué correos ya se
  enviaron. Sin TLS, igual que en Compose.

Si cambias los tiempos de reintento de un servicio (`RETRY_DELAYS*`), cambia también el TTL de
sus colas en `10-topology.json`: RabbitMQ rechaza declarar una cola existente con otros argumentos.

### Migraciones

Cuatro Jobs (`migrate-catalog`, `migrate-inventory`, `migrate-order`, `migrate-payment`) usan la
imagen de cada servicio con un comando nuevo: `migrate` en los de Go y `node dist/migrate.js` en
los de NestJS. Solo necesitan las variables de la base de datos y se conectan con
`sslmode=verify-full`. Son idempotentes: golang-migrate y TypeORM registran lo ya aplicado.
`make k8s-deploy` borra los Jobs anteriores y los vuelve a crear, porque un Job no se puede
modificar. `keycloak_db` la migra Keycloak al arrancar.

En Kubernetes los servicios arrancarán con `DB_MIGRATIONS_RUN=false`. En Compose no cambia nada:
la variable vale `true` por defecto y cada servicio migra al arrancar, como antes.

### Limitación: datos fijados a un nodo

Los tres StatefulSets llevan `nodeAffinity` al nodo server (`k3d-techstore-server-0`). Tienen
una sola réplica y un volumen `local-path`, que es un directorio de ese nodo. Consecuencias:

- Si cae un nodo agent, los datos no se ven afectados.
- Si cae el nodo server, PostgreSQL, RabbitMQ y Redis quedan Pending y **no se reprograman en
  otro nodo**: el volumen no puede seguirlos. Vuelven, con sus datos, cuando el nodo regresa.
- Reiniciar el pod o `k3d cluster stop/start` conserva los datos. `make k8s-down` los borra.

La alta disponibilidad de datos queda fuera del alcance. La mejora natural son operadores con
réplicas y almacenamiento replicado: CloudNativePG para PostgreSQL, el RabbitMQ Cluster Operator
(colas quorum) y Redis con Sentinel.

### Comprobación

```bash
make k8s-data-test
```

Lanza un pod cliente (`tls-client`) en el namespace y comprueba, entre otras cosas:

| Comprobación                                                     | Resultado esperado   |
| ---------------------------------------------------------------- | -------------------- |
| `psql` con `sslmode=verify-full` y la CA de TechStore            | conecta (TLS 1.3)    |
| `psql` con `verify-full` y una CA ajena con el mismo nombre      | rechazado            |
| `psql` con `sslmode=disable`                                     | rechazado            |
| `openssl s_client` a `rabbitmq:5671` validando cadena y nombre   | verifica             |
| Lo mismo con la CA ajena                                         | rechazado            |
| Puertos en claro de RabbitMQ (5672 y 15692)                      | cerrados             |
| Cinco bases y migraciones registradas en las cuatro de servicios | presentes            |
| Exchange, 45 colas durables y 11 bindings                        | presentes            |
| Usuario generado de RabbitMQ / usuario `guest`                   | entra / no existe    |
| Redis con contraseña / sin contraseña                            | responde / rechazado |
