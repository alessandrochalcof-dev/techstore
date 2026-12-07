# Kubernetes (k3d)

Docker Compose sigue siendo el entorno de desarrollo; Kubernetes es el destino de despliegue.
Este documento cubre el clúster local, la estructura de manifiestos y las imágenes. Los
manifiestos de cada componente se añaden en los pasos siguientes.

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

| Comando                | Qué hace                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make k8s-up`          | Crea el clúster (1 server + 2 agents), espera 3 nodos Ready y metrics-server y aplica los namespaces. Idempotente: si el clúster existe, lo arranca. |
| `make k8s-build`       | Construye las 9 imágenes con tag versionado y las importa en los 3 nodos.                                                                            |
| `make k8s-status`      | Nodos, `kubectl top nodes`, pods por estado, eventos Warning e imágenes por nodo.                                                                    |
| `make k8s-netpol-test` | Comprueba que el CNI aplica NetworkPolicies.                                                                                                         |
| `make k8s-down`        | Elimina el clúster y sus volúmenes.                                                                                                                  |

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
  base/                 namespaces (y, en los pasos siguientes, los manifiestos comunes)
  overlays/dev/         réplicas y observabilidad completas
  overlays/lite/        réplicas en 1, sin kube-prometheus-stack, Jaeger ni cAdvisor
  scripts/              cluster.sh, build.sh, netpol-check.sh, lib.sh
  tests/netpol/         prueba de NetworkPolicies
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
  (ignorado por git); el despliegue lo leerá para fijar el tag en los manifiestos.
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
