# Kubernetes (k3d)

Docker Compose sigue siendo el entorno de desarrollo; Kubernetes es el destino de despliegue.
El mismo sistema (WAF, Kong, Keycloak, cinco servicios, cuatro frontends, PostgreSQL, RabbitMQ,
Redis y la observabilidad) corre en un clúster local de k3d con 3 nodos, usando las mismas
imágenes, la misma configuración de Kong y del WAF y el mismo realm de Keycloak.

Contenido: [arquitectura](#arquitectura) · [requisitos](#requisitos) · [comandos](#comandos) ·
[entrada](#entrada-ingress-waf-y-kong) · [datos](#datos-y-mensajería) ·
[servicios](#servicios-y-frontends) · [observabilidad](#observabilidad-prometheus-alertmanager-y-grafana) ·
[seguridad](#seguridad-dentro-del-clúster) · [escalado y resiliencia](#escalado-y-resiliencia) ·
[CI](#validación-y-ci) · [resultados](#resultados-de-la-verificación-final).

## Arquitectura

### Nodos y namespaces

Un nodo server (plano de control) y dos agents. Cada namespace es una zona de confianza con sus
propias NetworkPolicies, su nivel de Pod Security y sus ServiceAccounts.

```mermaid
flowchart TB
  user["Navegador · app móvil"]
  lb["k3d-techstore-serverlb<br/>único contenedor con puertos publicados<br/>80 · 443 · 8180"]
  user --> lb

  subgraph cluster["Clúster k3d «techstore» (k3s v1.35)"]
    direction TB
    subgraph nodes["Nodos"]
      direction LR
      server["server-0<br/>plano de control<br/>+ datos (volúmenes local-path)"]
      a0["agent-0"]
      a1["agent-1"]
    end

    subgraph ks["kube-system (k3s)"]
      traefik["Traefik (Ingress)"]
      dns["CoreDNS"]
      ms["metrics-server"]
    end
    subgraph edge["techstore-edge · restricted"]
      waf["WAF ×2<br/>ModSecurity + OWASP CRS"]
    end
    subgraph apps["techstore-apps · restricted"]
      kong["Kong ×2–3 (HPA)"]
      svc["catalog ×2–4 · order ×2–4 (HPA)<br/>inventory ×2 · payment ×2 · notification ×2"]
      fe["shell ×2 · mfe-catalog ×2<br/>mfe-cart ×2 · mfe-orders ×2"]
    end
    subgraph identity["techstore-identity · restricted"]
      kc["Keycloak ×1"]
    end
    subgraph data["techstore-data · restricted"]
      pg[("PostgreSQL ×1")]
      mq{{"RabbitMQ ×1"}}
      redis[("Redis ×1")]
    end
    subgraph mon["monitoring · restricted"]
      prom["Prometheus · Alertmanager<br/>Grafana · alert-logger"]
    end
    subgraph monn["monitoring-nodes · privileged"]
      ne["node-exporter (DaemonSet)"]
    end
    cm["cert-manager<br/>CA de TechStore → un certificado por componente"]
  end

  lb --> traefik
  traefik --> waf
  traefik -- ":8180" --> kc
  waf --> kong
  waf --> fe
  kong --> svc
  svc --> data
  kc --> pg
  prom -. "/metrics por HTTPS" .-> apps & edge & data & identity & monn
  data -. "fijados por nodeAffinity" .- server
```

Las réplicas son las del overlay `dev`. Los componentes sin estado se reparten entre los tres
nodos con `topologySpreadConstraints`; los tres StatefulSets viven en `server-0`.

### De la petición al servicio

Hay TLS en cada salto, y cada cliente valida el certificado del siguiente con la CA de TechStore
y el nombre del Service. El navegador solo ve dos puertos: el 443 (tienda y API) y el 8180
(Keycloak).

```mermaid
flowchart LR
  nav["Navegador"]
  subgraph ks["kube-system"]
    tr["Traefik<br/>termina el TLS público (edge-tls)<br/>80 → 301 HTTPS · reintento"]
  end
  subgraph edge["techstore-edge"]
    waf["WAF<br/>SQLi/XSS → 403<br/>HSTS · CSP · límites"]
  end
  subgraph apps["techstore-apps"]
    kong["Kong (DB-less)<br/>JWT RS256 · rate limiting<br/>CORS · correlation-id"]
    spa["shell · mfe-*<br/>(nginx)"]
    cat["catalog"]
    ord["order"]
    notif["notification"]
    inv["inventory"]
    pay["payment"]
  end
  subgraph identity["techstore-identity"]
    kc["Keycloak"]
  end

  nav -- "HTTPS :443" --> tr
  nav -- "HTTPS :8180 (login OIDC + PKCE)" --> tr
  tr -- "TLS (waf-tls)" --> waf
  tr -- "TLS (keycloak-tls)" --> kc
  waf -- "/ y /mfe/*" --> spa
  waf -- "/api · gRPC" --> kong
  kong -- "/api/products" --> cat
  kong -- "/api/orders" --> ord
  kong -- "/api/notifications (SSE)" --> notif
  kong -- "/api/auth/me" --> kc
  ord -- "HTTPS: precios" --> cat
  ord -- "gRPC: CheckStock" --> inv
  cat & ord & notif & inv -. "JWKS" .-> kc
  pay ~~~ inv
```

`/metrics` no tiene ruta en el Ingress, ni en el WAF, ni en Kong: solo lo alcanza Prometheus
desde dentro del clúster.

### Flujo de una compra

La saga es la misma que en Compose ([arquitectura.md](arquitectura.md#2-secuencia-de-comprar-saga-coreografiada));
aquí se indica qué pieza de Kubernetes interviene en cada paso.

```mermaid
sequenceDiagram
  autonumber
  actor U as Cliente
  participant T as Traefik (Ingress)
  participant W as WAF (edge)
  participant K as Kong (apps)
  participant O as Order ×2–4
  participant I as Inventory ×2
  participant P as Payment ×2
  participant N as Notification ×2
  participant MQ as RabbitMQ (data)
  participant DB as PostgreSQL (data)

  U->>T: POST /api/orders (Bearer JWT)
  T->>W: TLS, reintento si un pod no responde
  W->>K: pasa el filtro de ModSecurity
  K->>O: JWT válido · Service order (cualquier réplica)
  O->>I: CheckStock (gRPC + TLS)
  O->>DB: pedido PENDING + evento en el Outbox (una transacción)
  O-->>U: 201 PENDING
  O->>MQ: order.created (relay del Outbox)
  MQ->>I: una réplica reserva stock (competing consumers)
  I->>MQ: inventory.reserved
  MQ->>P: una réplica cobra (simulado)
  P->>MQ: payment.approved
  MQ->>O: una réplica confirma el pedido
  O->>MQ: order.confirmed
  MQ->>N: todas las réplicas (cola efímera por pod)
  N-->>U: SSE order-status CONFIRMED
```

Cada flecha entre pods de namespaces distintos, o entre componentes del mismo, necesita una
NetworkPolicy que la permita. Si la réplica que procesaba un mensaje desaparece, RabbitMQ lo
entrega a otra y la idempotencia (`processed_events`) evita efectos duplicados.

### Flujos permitidos (NetworkPolicies)

Todo está denegado por defecto (entrada y salida) en los cinco namespaces. El diagrama muestra
los únicos flujos abiertos; la matriz completa, con puertos, está en
[Seguridad dentro del clúster](#networkpolicies-1).

```mermaid
flowchart LR
  ing["Traefik<br/>(kube-system)"]
  api["API de Kubernetes"]
  subgraph edge["techstore-edge"]
    waf["waf"]
  end
  subgraph apps["techstore-apps"]
    kong["kong"]
    fe["shell · mfe-*"]
    cat["catalog"]
    ord["order"]
    inv["inventory"]
    pay["payment"]
    notif["notification"]
    kcfg["Job kong-config"]
  end
  subgraph identity["techstore-identity"]
    kc["keycloak"]
  end
  subgraph data["techstore-data"]
    pg[("postgres")]
    mq{{"rabbitmq"}}
    redis[("redis")]
    mig["Jobs migrate-*"]
  end
  subgraph mon["monitoring"]
    prom["prometheus"]
    am["alertmanager"]
    al["alert-logger"]
  end

  ing -- "8443" --> waf
  ing -- "8443" --> kc
  waf -- "8000 · 9080" --> kong
  waf -- "8443" --> fe
  kong --> cat & ord & notif & inv
  kong -- "userinfo" --> kc
  ord --> cat & inv
  inv --> cat
  cat & ord & inv & notif -- "JWKS" --> kc
  cat & ord & inv & pay --> pg
  ord & inv & pay & notif --> mq
  cat & notif --> redis
  kc --> pg
  mig --> pg
  kcfg --> kc
  kcfg --> api
  prom -. "solo puertos de métricas<br/>(PostgreSQL y Redis, por sus exporters)" .-> waf & kong & cat & ord & inv & pay & notif & kc & pg & mq & redis
  prom --> am --> al
```

Lo que **no** está en el diagrama no pasa: un pod de `techstore-apps` que no sea un servicio no
llega a PostgreSQL, un pod ajeno no llega a Kong ni al WAF, y ningún pod de aplicación llega a la
API de Kubernetes. `make k8s-security-check` lo comprueba con pods temporales.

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

| Comando                                    | Qué hace                                                                                                                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make k8s-up`                              | Crea el clúster (1 server + 2 agents), espera 3 nodos Ready y metrics-server y aplica los namespaces. Idempotente: si el clúster existe, lo arranca.                                                                                                    |
| `make k8s-build`                           | Construye las 9 imágenes con tag versionado y las importa en los 3 nodos.                                                                                                                                                                               |
| `make k8s-deploy`                          | Instala cert-manager, ajusta Traefik, genera los Secrets que falten y aplica el overlay con el tag del último build y las URLs de `PUBLIC_HOST`. Espera, en orden, a datos, migraciones, Keycloak, servicios, seed, frontends, Kong y WAF. Idempotente. |
| `make k8s-test`                            | Pruebas de humo (pods, entrada, saga, réplicas de Order e Inventory, app móvil) y E2E de Playwright contra el clúster. `K8S_E2E_RUNS=3` repite Playwright tres veces.                                                                                   |
| `make k8s-data-test`                       | Comprueba la capa de datos: TLS verificado, rechazos, bases, migraciones, topología y Redis.                                                                                                                                                            |
| `make k8s-edge-test`                       | Comprueba la entrada desde este equipo: redirección a HTTPS, cabeceras, login PKCE, `iss`, 401 y 403.                                                                                                                                                   |
| `make k8s-security-check`                  | Seguridad del clúster: Pod Security, contenedores sin root, imágenes sin `:latest`, permisos de las ServiceAccounts, NetworkPolicies con pods temporales y Secrets fuera del repo y de los logs.                                                        |
| `make k8s-scan`                            | Escanea con Trivy las imágenes propias y las de terceros (HIGH y CRITICAL). No necesita el clúster.                                                                                                                                                     |
| `make k8s-demo-hpa`                        | Demo: carga con k6 y réplicas de los HPA subiendo y bajando.                                                                                                                                                                                            |
| `make k8s-demo-rollout`                    | Demo: versión nueva de un servicio y rollback con compras continuas, sin errores.                                                                                                                                                                       |
| `make k8s-demo-failover`                   | Demo: detiene un nodo agent, sigue comprando, muestra los pods reprogramados y lo reinicia.                                                                                                                                                             |
| `make k8s-netpol`                          | Regenera las NetworkPolicies desde la matriz de flujos (`deploy/k8s/tools/netpol.py`).                                                                                                                                                                  |
| `make k8s-monitor-test`                    | Observabilidad: targets en `up`, scrapes HTTPS con la CA, reglas, dashboards con datos tras una compra y `/metrics` cerrado desde fuera.                                                                                                                |
| `make k8s-alert-test`                      | Escala Payment a 0 y espera `ServiceDown` en Prometheus y en alert-logger (unos 2 minutos).                                                                                                                                                             |
| `make k8s-grafana` / `make k8s-prometheus` | Abre Grafana (`localhost:3300`) o Prometheus (`localhost:9090`) con un port-forward.                                                                                                                                                                    |
| `make k8s-status`                          | Nodos, `kubectl top nodes`, pods por estado, eventos Warning e imágenes por nodo.                                                                                                                                                                       |
| `make k8s-netpol-test`                     | Comprueba que el CNI aplica NetworkPolicies.                                                                                                                                                                                                            |
| `make k8s-down`                            | Elimina el clúster y sus volúmenes.                                                                                                                                                                                                                     |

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

El balanceador reenvía 80 y 443 a Traefik, que entrega el tráfico al WAF; todo el tráfico de la
aplicación pasa por el WAF. El 8180 es de Keycloak, igual que en Compose, para que el `iss` de
los tokens no cambie entre entornos. Ver [Entrada](#entrada-ingress-waf-y-kong).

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
  base/identity/        Keycloak, su certificado y su Ingress
  base/apps/            Kong, Job kong-config, servicios, frontends, seed, ConfigMaps y certificados
  base/edge/            WAF, Ingress, certificado público y transporte TLS de Traefik
  components/observability/  exporters, alert-logger, ServiceMonitors, alertas y dashboards
  platform/             cert-manager, ajustes de Traefik y valores de kube-prometheus-stack
  tools/                netpol.py: genera las NetworkPolicies desde la matriz de flujos
  secrets/              plantillas de los Secrets (sin valores)
  overlays/dev/         réplicas y observabilidad completas
  overlays/lite/        réplicas en 1, sin kube-prometheus-stack, Jaeger ni cAdvisor
  scripts/              cluster.sh, build.sh, deploy.sh, test.sh, *-check.sh y lib.sh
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

Los ConfigMaps de configuración se generan de los mismos ficheros que usa Compose
(`gateway/kong.yml`, `gateway/docker-entrypoint.sh`, `infra/waf/*`,
`infra/keycloak/realm-techstore.json`, `infra/postgres/*`). Como están fuera de `deploy/k8s`,
Kustomize necesita un permiso explícito. Para ver lo que aplica un overlay sin tocar el clúster:

```bash
kubectl kustomize --load-restrictor LoadRestrictionsNone deploy/k8s/overlays/lite
```

El overlay `dev` pone 2 réplicas de WAF, Kong, Catalog, Order y Shell, repartidas entre nodos;
`lite` deja 1 de cada uno.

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

Cada componente declara un `Certificate` y recibe un Secret con `tls.crt`, `tls.key` y `ca.crt`:

| Namespace            | Certificados                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `techstore-edge`     | `edge-tls` (el público, lo presenta Traefik) y `waf-tls`                                                                |
| `techstore-identity` | `keycloak-tls`                                                                                                          |
| `techstore-apps`     | `kong-tls` y uno por servicio y frontend (`catalog`, `inventory`, `order`, `payment`, `notification`, `shell`, `mfe-*`) |
| `techstore-data`     | `postgres-tls` y `rabbitmq-tls`                                                                                         |

- **SAN**: nombre corto del Service, sus nombres completos, `localhost` y `127.0.0.1`. Cuando
  `PUBLIC_HOST` no es `localhost`, `make k8s-deploy` lo añade a todos (como IP o como nombre DNS).
- **Renovación**: duran un año y cert-manager los renueva solo 30 días antes de caducar,
  actualizando el Secret. Keycloak recarga su certificado sin reiniciar; los demás lo leen al
  arrancar: `kubectl -n <namespace> rollout restart deployment/<nombre>` (o `statefulset/…`).
- La llave de la CA solo existe en `infra/certs` (ignorado por git) y en el Secret del clúster.

## Secrets

| Secret                       | Contenido                                                             |
| ---------------------------- | --------------------------------------------------------------------- |
| `postgres-credentials`       | Usuario y contraseña de PostgreSQL                                    |
| `rabbitmq-credentials`       | Usuario y contraseña de RabbitMQ (para los clientes)                  |
| `rabbitmq-definitions-users` | Usuario con el hash de la contraseña (lo importa el broker)           |
| `redis-credentials`          | Contraseña de Redis                                                   |
| `keycloak-credentials`       | Administrador de la consola de Keycloak                               |
| `keycloak-realm-secrets`     | Usuarios de prueba, secreto del cliente de pruebas y login con Google |

- Las contraseñas se generan con `openssl rand` la primera vez; en los despliegues siguientes
  se conservan, porque los datos del volumen ya dependen de ellas.
- En el repo solo hay plantillas (`deploy/k8s/secrets/*.yaml.tpl`). El script sustituye los
  marcadores en memoria y envía el resultado a `kubectl apply` por la entrada estándar: los
  valores no se escriben en disco, no van en argumentos de comandos y no aparecen en los logs.
- Los cuatro primeros están en `techstore-data` y sus valores son siempre aleatorios,
  independientes de `.env`. `postgres-credentials` se copia a `techstore-identity` para Keycloak,
  y los de PostgreSQL, RabbitMQ y Redis a `techstore-apps` para los servicios.
- Los de Keycloak (`techstore-identity`) toman de `.env` lo que esté definido (`ADMIN_*`,
  `CUSTOMER_*`, `KEYCLOAK_ADMIN*`, `KEYCLOAK_TESTS_CLIENT_SECRET`, `GOOGLE_*`) y generan el resto:
  son las identidades de demostración que usan las pruebas y la app móvil.
- Para leer un valor:
  `kubectl -n techstore-identity get secret keycloak-credentials -o jsonpath='{.data.KEYCLOAK_ADMIN_PASSWORD}' | base64 -d`.
- Para rotarlas hay que recrear el volumen del componente (o el clúster con `make k8s-down`):
  PostgreSQL y RabbitMQ solo aplican el usuario inicial sobre un volumen vacío.

## Entrada: Ingress, WAF y Kong

```
navegador ──TLS (edge-tls)──▶ Traefik ──TLS (waf-tls)──▶ WAF ──TLS (kong-tls)──▶ Kong ──TLS──▶ servicios
                               │  :8180
                               └────────TLS (keycloak-tls)──▶ Keycloak ──TLS──▶ PostgreSQL
```

TLS en cada salto, y cada cliente valida el certificado del siguiente con la CA y el nombre
del servicio. No hay ningún `insecureSkipVerify`.

| Componente | Namespace            | Qué hace                                                                                   |
| ---------- | -------------------- | ------------------------------------------------------------------------------------------ |
| Traefik    | `kube-system`        | Ingress de k3s. Termina el TLS del navegador y reencripta hacia el WAF y hacia Keycloak.   |
| WAF        | `techstore-edge`     | ModSecurity + OWASP CRS en modo bloqueo. Añade las cabeceras de seguridad. Reenvía a Kong. |
| Kong       | `techstore-apps`     | DB-less: JWT RS256, rate limiting, CORS, correlation-id, límite de tamaño y métricas.      |
| Keycloak   | `techstore-identity` | Realm `techstore` importado del mismo JSON que Compose.                                    |

- **Traefik** se ajusta con un `HelmChartConfig` (`platform/traefik-config.yaml.tpl`): entrypoint
  `keycloak` en el puerto público de Keycloak, redirección permanente de HTTP a HTTPS y recursos.
  Hacia los backends usa un `ServersTransport` por servicio con `rootCAs` (ConfigMap
  `techstore-ca`) y `serverName`. El certificado público es el de por defecto (`TLSStore`), porque
  se llega por `localhost` o por IP y una IP no envía SNI.
- **WAF**: misma plantilla de nginx y mismas reglas que Compose. Los nombres de los upstreams
  llegan por variables (`KONG_HOST`, `SHELL_HOST`, `MFE_*_HOST`) porque el `resolver` de nginx
  necesita el nombre completo del Service; el certificado se sigue validando contra el nombre corto.
- **Keycloak**: `KC_HOSTNAME` es `https://<PUBLIC_HOST>:<puerto>`, así que el `iss` de los tokens
  es el mismo para el navegador y para los servicios. Una réplica con caché local. El realm se
  importa solo al crear `keycloak_db`: si cambias `PUBLIC_HOST` después, las URLs de redirección
  del realm quedan con el valor anterior y hay que recrear el clúster (`make k8s-down`).
- **Kong**: el Job `kong-config` ejecuta el mismo script que el entrypoint de Compose
  (`gateway/docker-entrypoint.sh`, con `KONG_RENDER_ONLY`): descarga la clave pública RS256 del
  realm por HTTPS, completa `gateway/kong.yml` y publica el resultado como ConfigMap
  `kong-declarative`; si cambió, reinicia Kong. Corre en cada `make k8s-deploy`; si Keycloak rota
  su clave, basta con volver a desplegar. Su ServiceAccount solo puede tocar ese ConfigMap y ese
  Deployment. La Admin API de Kong solo escucha en loopback.

Limitaciones conocidas:

- **Rate limiting por IP**: tras el balanceador de k3d y Traefik, Kong ve la IP del proxy, no la
  del cliente, así que el límite por IP actúa como un límite global. Además es `policy: local`:
  con 2 réplicas de Kong (overlay `dev`) cada una lleva su cuenta.
- Kong registra errores al enviar trazas a Jaeger, que no se despliega en el clúster.
- La consola de administración de Keycloak queda accesible en su puerto, como en Compose.

### Comprobación de la entrada

```bash
make k8s-edge-test
```

Primero revisa la configuración (transportes TLS de Traefik, WAF en bloqueo, certificados
emitidos) y luego ejecuta `tests/e2e/k8s-edge.e2e.mjs` desde este equipo, validando el
certificado público con la CA:

| Comprobación                                                        | Resultado esperado                            |
| ------------------------------------------------------------------- | --------------------------------------------- |
| `http://<PUBLIC_HOST>/…`                                            | 301 a `https://…`                             |
| Certificado público                                                 | firmado por la CA, SAN con `PUBLIC_HOST`      |
| Cabeceras (HSTS, CSP, `X-Content-Type-Options`, `X-Frame-Options`…) | presentes                                     |
| SQLi y XSS en la URL y en el cuerpo                                 | 403 del WAF                                   |
| Método no permitido / rutas `/metrics`                              | 405 / 404                                     |
| Login en el formulario de Keycloak (Authorization Code + PKCE)      | tokens RS256                                  |
| `iss` del access token, del id token y del descubrimiento OIDC      | `https://<PUBLIC_HOST>:8180/realms/techstore` |
| Contraseña incorrecta                                               | no inicia sesión                              |
| `/api/orders`, `/api/auth/me` y el stream SSE sin token             | 401 con `X-Correlation-ID`                    |
| Token manipulado o con firma inválida                               | 401                                           |
| `/api/auth/me` con token (Kong → Keycloak por HTTPS)                | 200, límite 20/min                            |
| Preflight CORS desde el origen público / desde otro origen          | permitido / no permitido                      |

El login de la prueba no usa navegador: envía el formulario de Keycloak con `fetch`, así no
depende de tener Chromium instalado.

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

## Servicios y frontends

`base/apps/services.yaml` y `base/apps/frontends.yaml` definen un Deployment, un Service y un
PodDisruptionBudget por componente; el código y las variables son los de Compose.

| Componente                                | Puertos                    | Réplicas (dev / lite) | Consume de RabbitMQ                           |
| ----------------------------------------- | -------------------------- | --------------------- | --------------------------------------------- |
| catalog (Go)                              | HTTPS 8080                 | 2 / 1                 | no                                            |
| inventory (Go)                            | gRPC+TLS 50051, HTTPS 8081 | 1 / 1                 | `inventory.*`                                 |
| order (NestJS)                            | HTTPS 3000                 | 2 / 1                 | `order.*`                                     |
| payment (NestJS)                          | HTTPS 3000                 | 1 / 1                 | `payment.*`                                   |
| notification (NestJS)                     | HTTPS 3000                 | 1 / 1                 | `notification.email` y una cola efímera (SSE) |
| shell (nginx)                             | HTTPS 8443                 | 2 / 1                 | no                                            |
| mfe-catalog, mfe-cart, mfe-orders (nginx) | HTTPS 8443                 | 1 / 1                 | no                                            |

- **Configuración**: ConfigMaps generados en `base/apps/kustomization.yaml` (`services-common` y
  uno por servicio, con los valores por defecto de `.env.example`). Llevan un sufijo con el hash
  del contenido: al cambiar un valor, los Deployments se reinician solos. El `iss` de Keycloak
  sale de `techstore-public` (depende de `PUBLIC_HOST`).
- **Credenciales**: por `secretKeyRef` a los Secrets copiados de `techstore-data`. `AMQP_URL` y
  `REDIS_URL` se componen en el pod con `$(VAR)`; no hay contraseñas en los manifiestos.
- **Nombres**: PostgreSQL, RabbitMQ y Redis por su FQDN (`*.techstore-data.svc.cluster.local`,
  que está en los SAN); entre servicios, por nombre corto (`catalog`, `inventory`).
- **Probes**: `startupProbe`, `readinessProbe` y `livenessProbe` contra el `/health` HTTPS de
  cada componente. `/health` comprueba las dependencias (base, Redis, RabbitMQ): si una cae, el
  pod sale del Service a los 20 s y solo se reinicia si sigue fallando 2 minutos.
- **Recursos**: requests y limits en todos los contenedores (Go 50m/48Mi–500m/128Mi, NestJS
  100m/160Mi–500m/384Mi, nginx 10m/24Mi–200m/64Mi).
- **Datos de demostración**: los Jobs `seed-catalog` y `seed-inventory` (los mismos comandos
  `seed` de `make seed`, idempotentes) corren en cada despliegue; el de Inventory reintenta
  hasta que Catalog responde.
- **Trazas**: apagadas (sin `OTEL_EXPORTER_OTLP_ENDPOINT`) hasta desplegar Jaeger.

### Endurecimiento de los pods

Todos los pods de `techstore-apps` (y los de Kong y el WAF):

- `runAsNonRoot` con UID numérico: 65532 (Go, distroless), 1000 (Node), 101 (nginx), 1001 (Kong);
- `readOnlyRootFilesystem: true`; lo que necesita escribir va a volúmenes `emptyDir` con
  límite de tamaño: `/tmp` y, en nginx, `/run` (PID) y `/var/cache/nginx`;
- `allowPrivilegeEscalation: false`, `capabilities: drop: [ALL]` y seccomp `RuntimeDefault`;
- sin token de ServiceAccount (`automountServiceAccountToken: false`) y sin variables de entorno
  de otros Services (`enableServiceLinks: false`);
- imágenes con versión fija: `techstore/<nombre>:<versión>-<commit>`, nunca `:latest`.

`make k8s-test` lo comprueba sobre los pods en ejecución, no sobre los manifiestos.

### Réplicas, reparto y PodDisruptionBudget

- `topologySpreadConstraints` por `kubernetes.io/hostname` con `maxSkew: 1`: las réplicas se
  reparten entre los 3 nodos. Es `ScheduleAnyway` para que, si cae un nodo, los pods se puedan
  reprogramar en los que quedan.
- Un PodDisruptionBudget por Deployment con `maxUnavailable: 1`: un drenaje de nodo saca como
  mucho un pod de cada componente a la vez (con 2 réplicas siempre queda una sirviendo) y no
  se bloquea en el overlay `lite`, donde hay una sola.
- Despliegues con `maxSurge: 1` y `maxUnavailable: 0`: la réplica nueva tiene que estar lista
  antes de retirar una vieja.

### Consumidores de RabbitMQ con varias réplicas

- **Competing consumers**: todas las réplicas de un servicio consumen de las mismas colas
  durables (`inventory.order-created`, `order.payment-approved`, …), así que RabbitMQ entrega
  cada mensaje a una sola. Con 3 réplicas, cada cola tiene 3 consumidores.
- **Idempotencia**: la entrega es "al menos una vez", así que un evento puede repetirse. Cada
  consumidor registra el `eventId` en `processed_events` dentro de la misma transacción que su
  efecto; un duplicado no vuelve a reservar stock, cobrar ni cambiar el pedido. Notification
  deduplica el correo en Redis (`SET NX`).
- **Outbox**: el relay lee con `FOR UPDATE SKIP LOCKED`, de modo que dos réplicas de Order no
  publican la misma fila a la vez.
- **SSE**: cada réplica de Notification recibe todos los eventos en una cola efímera propia,
  porque el cliente puede estar conectado a cualquiera.

`tests/e2e/k8s-replicas.e2e.mjs` (parte de `make k8s-test`) escala Order e Inventory a 3
réplicas, comprueba 3 consumidores por cola, lanza 12 pedidos en paralelo y cuenta en las bases:
12 pedidos CONFIRMED, 12 reservas, 12 pagos y el stock 12 unidades menor. Después marca como no
publicados los eventos de esos pedidos en el Outbox (se republican con el mismo `eventId`) y
verifica que nada cambia y que las colas de mensajes muertos siguen vacías. Al final devuelve
las réplicas a su valor.

### Pruebas contra el clúster

```bash
make k8s-test                 # humo + Playwright una vez
K8S_E2E_RUNS=3 make k8s-test  # Playwright tres veces seguidas
```

Playwright necesita Chromium una vez: `pnpm --filter @techstore/e2e exec playwright install chromium`.

| Bloque     | Qué cubre                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| Estado     | Réplicas listas, reparto entre nodos, endurecimiento de los pods, imágenes con versión y PodDisruptionBudgets          |
| Entrada    | Las 14 pruebas de `make k8s-edge-test`                                                                                 |
| Saga       | Compra CONFIRMED, pago rechazado y límite → CANCELLED, stock por gRPC y eventos SSE                                    |
| Réplicas   | La prueba de consumidores descrita arriba                                                                              |
| App móvil  | Login PKCE de `techstore-mobile`, `/api/auth/me`, catálogo, compra y cancelación en vivo (cabeceras de Android)        |
| Playwright | Registro y login en Keycloak, catálogo, compra CONFIRMED en vivo, stock insuficiente → CANCELLED, caída de cada remote |

- Son las mismas pruebas de Compose con `E2E_STACK=k8s`: "apagar" un microfrontend es escalar su
  Deployment a 0. El navegador confía solo en los certificados públicos de `edge-tls` y
  `keycloak-tls` (por su clave pública, sin ignorar errores TLS).
- La comprobación de métricas `client_platform` en Prometheus se omite hasta desplegar la
  observabilidad.
- **App móvil**: con `PUBLIC_HOST=localhost` el clúster usa los mismos puertos que Compose
  (443 y 8180), así que el celular por USB funciona igual con `make mobile-android-reverse`,
  sin recompilar la app. En modo LAN la app necesita `EXPO_PUBLIC_API_URL` y
  `EXPO_PUBLIC_KEYCLOAK_ISSUER` con la IP.
- Si un Service se crea cuando Kong ya estaba en marcha, Kong puede responder un 500 puntual
  hasta que caduque su caché negativa de DNS (segundos). No ocurre en un despliegue desde cero.

## Observabilidad (Prometheus, Alertmanager y Grafana)

`make k8s-deploy` instala **kube-prometheus-stack** con Helm en `monitoring` (chart fijado en
`KPS_CHART_VERSION`, hoy 94.5.0; valores en `deploy/k8s/platform/kube-prometheus-stack-values.yaml`)
y aplica el componente `deploy/k8s/components/observability`.

- **Bajo consumo**: una réplica de cada pieza, retención de 6 h (1 GB como máximo) en un
  `emptyDir`, scrape cada 15 s, sin las reglas genéricas del chart y sin scrapes del plano de
  control (en k3s es un solo proceso). En total, alrededor de 1,1 GiB de RAM.
- **Overlay `lite`**: no la despliega. `K8S_OBSERVABILITY=true make k8s-deploy` la añade.

### Qué se scrapea

| Job                           | Origen                                                     | Transporte                 |
| ----------------------------- | ---------------------------------------------------------- | -------------------------- |
| `services`                    | catalog, inventory, order, payment, notification           | HTTPS, CA de TechStore     |
| `kong`                        | Status API de Kong (8100)                                  | HTTPS, CA de TechStore     |
| `rabbitmq`, `rabbitmq-queues` | plugin `rabbitmq_prometheus` (15691)                       | HTTPS, CA de TechStore     |
| `postgres`, `redis`           | postgres-exporter y redis-exporter (`techstore-data`)      | HTTPS, CA de TechStore     |
| `waf`                         | nginx-prometheus-exporter, sidecar de cada réplica del WAF | HTTPS, CA de TechStore     |
| `waf-responses`               | waf-log-exporter (códigos de estado por syslog)            | HTTPS, CA de TechStore     |
| `kubelet`                     | kubelet y cAdvisor de los 3 nodos (CPU y memoria por pod)  | HTTPS, CA del clúster      |
| `keycloak`                    | interfaz de gestión (9000)                                 | HTTP dentro del clúster    |
| `node-exporter`               | los 3 nodos                                                | HTTP dentro del clúster    |
| `kube-state-metrics`, `kps-*` | estado de los objetos y el propio stack                    | HTTP(S) dentro del clúster |

- Cada ServiceMonitor HTTPS valida el certificado con `tlsConfig.ca` (ConfigMap `techstore-ca`
  de su namespace) y `serverName`. **No hay `insecureSkipVerify` en ningún scrape**: el del
  kubelet, que el chart trae activado, se cambió por la CA del clúster (`kube-root-ca.crt`).
- Los servicios conservan el job `services` y la etiqueta `service` de Compose, así que las
  reglas y los dashboards son los mismos ficheros, sin copia.
- En HTTP quedan Keycloak (como en Compose, decisión 103) y los componentes del propio chart;
  nada de eso sale del clúster.

### Alertas

- Las reglas de Compose (`infra/prometheus/rules/alerts.yml` y `recording.yml`) se convierten en
  `PrometheusRule` en cada despliegue: el contenido del fichero pasa a ser el `spec`.
- `rules-kubernetes.yaml` añade `PodCrashLooping`, `NodeNotReady`, `DeploymentReplicasMismatch`
  y `HPAMaxedOut` (métricas de kube-state-metrics).
- Alertmanager enruta todo al webhook de **alert-logger** (`https://alert-logger:8443/alerts`,
  validado con la CA), que registra cada alerta en JSON:
  `kubectl -n monitoring logs deployment/alert-logger`.

### Dashboards

Grafana carga con su sidecar los ConfigMaps etiquetados `grafana_dashboard`: los cinco de
`infra/observability/grafana/dashboards` y `TechStore · Kubernetes` (nodos, pods, réplicas y
HPA). Los dos paneles de contenedores del dashboard de infraestructura dependen de nombres de
Docker Compose y aquí quedan vacíos; su equivalente está en el de Kubernetes.

```bash
make k8s-grafana   # http://localhost:3300
kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d
```

### /metrics no sale del clúster

Prometheus, Alertmanager y Grafana son Services `ClusterIP` sin Ingress: solo se llega con
`kubectl port-forward` (a 127.0.0.1). El WAF sigue respondiendo 404 a cualquier ruta `/metrics`.

### Comprobación

| Prueba                 | Resultado esperado                                                   |
| ---------------------- | -------------------------------------------------------------------- |
| Targets                | 33 en `up`, 16 jobs, los 5 servicios y los 3 nodos                   |
| TLS                    | ningún `insecure_skip_verify`; todo job HTTPS con CA                 |
| Reglas                 | las de TechStore y las 4 de Kubernetes, todas en estado `ok`         |
| Dashboards             | los 6 cargados; tras una compra, todas sus consultas devuelven datos |
| `/metrics` desde fuera | 404 (o el `index.html` del Shell), nunca métricas                    |
| `make k8s-alert-test`  | `ServiceDown` de Payment en `firing` y registrada por alert-logger   |

Pendiente: las trazas (Jaeger) y la comprobación de `client_platform` de las pruebas móviles
siguen desactivadas en el clúster.

## Seguridad dentro del clúster

### NetworkPolicies

Cada namespace (`techstore-edge`, `techstore-apps`, `techstore-data`, `techstore-identity` y
`monitoring`) tiene:

1. `default-deny`: ningún pod recibe ni inicia conexiones;
2. `allow-dns`: todos pueden consultar a CoreDNS, y solo a CoreDNS;
3. una política por componente con exactamente sus flujos de entrada y de salida. Un flujo
   necesita permiso en los dos extremos (salida del origen y entrada del destino).

Las políticas se **generan** desde la matriz de `deploy/k8s/tools/netpol.py` (`make k8s-netpol`),
que es también el origen de las tablas siguientes: para abrir un flujo se añade una línea a la
matriz y se regenera. Los ficheros generados (`base/network-policies.yaml` y
`components/observability/network-policies.yaml`) están versionados.

#### Base

| Origen                                                                      | Destino                                           | Puertos    | Motivo                                             |
| --------------------------------------------------------------------------- | ------------------------------------------------- | ---------- | -------------------------------------------------- |
| Ingress (Traefik, `kube-system`)                                            | waf (`edge`)                                      | 8443       | Ingress → WAF (único punto de entrada)             |
| waf (`edge`)                                                                | kong (`apps`)                                     | 8000, 9080 | WAF → Kong (REST y gRPC)                           |
| waf (`edge`)                                                                | shell, mfe-catalog, mfe-cart, mfe-orders (`apps`) | 8443       | WAF → Shell y microfrontends                       |
| kong (`apps`)                                                               | catalog (`apps`)                                  | 8080       | Kong → Catalog                                     |
| kong (`apps`)                                                               | order, notification (`apps`)                      | 3000       | Kong → Order y Notification                        |
| kong (`apps`)                                                               | inventory (`apps`)                                | 50051      | Kong → Inventory (gRPC)                            |
| kong (`apps`)                                                               | keycloak (`identity`)                             | 8443       | Kong → Keycloak (userinfo)                         |
| kong-config (`apps`)                                                        | keycloak (`identity`)                             | 8443       | Job kong-config → Keycloak (clave pública)         |
| kong-config (`apps`)                                                        | API de Kubernetes                                 | 6443       | Job kong-config → API (ConfigMap kong-declarative) |
| catalog, inventory, order, notification (`apps`)                            | keycloak (`identity`)                             | 8443       | Servicios → Keycloak (JWKS)                        |
| catalog, inventory, order, payment, seed-catalog, seed-inventory (`apps`)   | postgres (`data`)                                 | 5432       | Servicios y seed → PostgreSQL                      |
| inventory, order, payment, notification (`apps`)                            | rabbitmq (`data`)                                 | 5671       | Servicios → RabbitMQ (amqps)                       |
| catalog, notification, seed-catalog (`apps`)                                | redis (`data`)                                    | 6379       | Catalog y Notification → Redis                     |
| order (`apps`)                                                              | inventory (`apps`)                                | 50051      | Order → Inventory (gRPC CheckStock)                |
| order, inventory, seed-inventory (`apps`)                                   | catalog (`apps`)                                  | 8080       | Order e Inventory → Catalog                        |
| migrate-catalog, migrate-inventory, migrate-order, migrate-payment (`data`) | postgres (`data`)                                 | 5432       | Jobs de migración → PostgreSQL                     |
| Ingress (Traefik, `kube-system`)                                            | keycloak (`identity`)                             | 8443       | Ingress → Keycloak (login OIDC)                    |
| keycloak (`identity`)                                                       | postgres (`data`)                                 | 5432       | Keycloak → PostgreSQL                              |

#### Con observabilidad

| Origen                                                                                | Destino                                                  | Puertos     | Motivo                                                  |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------- | ----------- | ------------------------------------------------------- |
| prometheus (`monitoring`)                                                             | catalog (`apps`)                                         | 8080        | Prometheus → /metrics de Catalog                        |
| prometheus (`monitoring`)                                                             | inventory (`apps`)                                       | 8081        | Prometheus → /metrics de Inventory                      |
| prometheus (`monitoring`)                                                             | order, payment, notification (`apps`)                    | 3000        | Prometheus → /metrics de los servicios NestJS           |
| prometheus (`monitoring`)                                                             | kong (`apps`)                                            | 8100        | Prometheus → Status API de Kong                         |
| prometheus (`monitoring`)                                                             | keycloak (`identity`)                                    | 9000        | Prometheus → métricas de Keycloak                       |
| prometheus (`monitoring`)                                                             | rabbitmq (`data`)                                        | 15691       | Prometheus → métricas de RabbitMQ                       |
| prometheus (`monitoring`)                                                             | postgres-exporter (`data`)                               | 9187        | Prometheus → postgres-exporter                          |
| prometheus (`monitoring`)                                                             | redis-exporter (`data`)                                  | 9121        | Prometheus → redis-exporter                             |
| prometheus (`monitoring`)                                                             | waf (`edge`)                                             | 9113        | Prometheus → exporter del WAF                           |
| prometheus (`monitoring`)                                                             | waf-log-exporter (`edge`)                                | 9114        | Prometheus → waf-log-exporter                           |
| prometheus (`monitoring`)                                                             | alertmanager (`monitoring`)                              | 9093, 8080  | Prometheus → Alertmanager (alertas y métricas)          |
| prometheus (`monitoring`)                                                             | grafana (`monitoring`)                                   | 3000        | Prometheus → métricas de Grafana                        |
| prometheus (`monitoring`)                                                             | kube-state-metrics (`monitoring`)                        | 8080        | Prometheus → kube-state-metrics                         |
| prometheus (`monitoring`)                                                             | kube-prometheus-stack-prometheus-operator (`monitoring`) | 10250       | Prometheus → métricas del operador                      |
| prometheus (`monitoring`)                                                             | prometheus (`monitoring`)                                | 9090, 8080  | Prometheus → sí mismo                                   |
| prometheus (`monitoring`)                                                             | nodos (kubelet, node-exporter)                           | 10250, 9100 | Prometheus → kubelet y node-exporter de cada nodo       |
| prometheus (`monitoring`)                                                             | API de Kubernetes                                        | 6443        | Prometheus → API (descubrimiento de targets)            |
| waf (`edge`)                                                                          | waf-log-exporter (`edge`)                                | 5514/UDP    | WAF → waf-log-exporter (syslog)                         |
| postgres-exporter (`data`)                                                            | postgres (`data`)                                        | 5432        | postgres-exporter → PostgreSQL                          |
| redis-exporter (`data`)                                                               | redis (`data`)                                           | 6379        | redis-exporter → Redis                                  |
| alertmanager (`monitoring`)                                                           | alert-logger (`monitoring`)                              | 8443        | Alertmanager → webhook alert-logger                     |
| grafana (`monitoring`)                                                                | prometheus (`monitoring`)                                | 9090        | Grafana → Prometheus (consultas)                        |
| grafana, kube-state-metrics, kube-prometheus-stack-prometheus-operator (`monitoring`) | API de Kubernetes                                        | 6443        | Grafana (sidecars), kube-state-metrics y operador → API |
| cualquiera                                                                            | kube-prometheus-stack-prometheus-operator (`monitoring`) | 10250       | API server → webhook de admisión del operador           |

Notas:

- **Todo lo que no está en la tabla está bloqueado**: un pod nuevo en `techstore-apps` no llega
  a PostgreSQL ni a Kong, y un namespace ajeno no llega a nada.
- PostgreSQL, RabbitMQ y Redis no inician ninguna conexión (solo DNS).
- La API de Kubernetes y los nodos no son pods: se permiten como "cualquier IP fuera de la red
  de pods y de Services" en su puerto (6443, 10250, 9100).
- El webhook de admisión del operador de Prometheus acepta cualquier origen en su puerto: lo
  llama el API server desde la red del nodo, que no se puede seleccionar por etiquetas. Es un
  endpoint TLS que solo valida recursos.
- Prometheus llega al puerto de métricas de cada componente; en los servicios ese puerto es el
  mismo de la API (`/metrics` va en el mismo servidor HTTPS).
- Las sondas del kubelet no se ven afectadas (el tráfico del propio nodo siempre pasa).
- `kube-system`, `cert-manager` y `monitoring-nodes` no llevan políticas: son de la plataforma
  (y node-exporter usa la red del nodo, donde no aplican).
- Keycloak no tiene salida a internet: el login con Google (`GOOGLE_LOGIN_ENABLED`) necesitaría
  añadir ese flujo.
- `make k8s-data-test` crea una política temporal para su pod cliente y la borra al terminar.

### Pod Security Standards

| Namespace                                                                                | Nivel        | Motivo                                                                                       |
| ---------------------------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------- |
| `techstore-edge`, `techstore-apps`, `techstore-data`, `techstore-identity`, `monitoring` | `restricted` | Todos los pods corren sin root, sin capacidades, sin escalada y con seccomp `RuntimeDefault` |
| `monitoring-nodes`                                                                       | `privileged` | Solo node-exporter: necesita `hostNetwork`, `hostPID` y `hostPath` para medir el nodo        |

Los namespaces llevan `pod-security.kubernetes.io/enforce` (además de `audit` y `warn`): el API
server **rechaza** cualquier pod que no cumpla. Ningún componente necesitó `baseline`;
node-exporter se movió a un namespace propio para no rebajar el nivel de `monitoring`.

### RBAC y ServiceAccounts

- Una ServiceAccount por componente (`base/serviceaccounts.yaml`), con
  `automountServiceAccountToken: false` en la cuenta y en el pod. Nadie usa `default`.
- Las aplicaciones no tienen ningún Role ni ClusterRole: no pueden leer Secrets, ConfigMaps ni
  pods (`kubectl auth can-i` lo confirma en la prueba).
- Excepciones, las únicas con token montado:

| ServiceAccount                      | Permisos                                                                                |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| `techstore-apps/kong-config` (Job)  | Role: su ConfigMap `kong-declarative` y reiniciar el Deployment `kong`                  |
| `monitoring/kps-prometheus`         | ClusterRole de solo lectura para descubrir targets (nodos, services, endpoints, pods)   |
| `monitoring/kps-kube-state-metrics` | ClusterRole de solo lectura (list/watch) sobre los objetos cuyo estado publica          |
| `monitoring/kps-operator`           | ClusterRole del operador: gestiona Prometheus y Alertmanager y sus Secrets de config    |
| `monitoring/kps-grafana`            | Role en `monitoring`: ConfigMaps y Secrets de dashboards y datasources (no del clúster) |

- Nadie tiene `cluster-admin`. kube-state-metrics puede listar Secrets (solo metadatos en sus
  métricas) y el operador puede escribirlos: son los permisos estándar del chart.

### Secrets

- **En el repositorio** no hay ninguno: solo plantillas `deploy/k8s/secrets/*.yaml.tpl` con
  marcadores. `.env`, `infra/certs/**/*.key` y `deploy/k8s/.build/` están en `.gitignore`.
- **En los logs** tampoco: `make k8s-security-check` busca cada valor secreto del clúster en los
  logs de todos los pods y en los ficheros versionados.
- Las identidades de demostración (usuarios de prueba, administrador de Keycloak, Grafana)
  toman su valor de `.env`. Si `.env` conserva los `change_me_*` de `.env.example`, la prueba lo
  avisa: son valores públicos y hay que cambiarlos antes de crear el clúster.

#### Rotación

| Secret                                           | Cómo rotarlo                                                                                                                                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Certificados TLS (`*-tls`)                       | Automática: cert-manager los renueva 30 días antes de caducar. Forzarla: `kubectl -n <ns> delete secret <nombre>-tls` y reiniciar el Deployment.                                                       |
| `redis-credentials`                              | Borrar el Secret en `techstore-data`, `make k8s-deploy` (genera otro y lo copia) y reiniciar Redis y sus clientes (catalog, notification, redis-exporter).                                             |
| `postgres-credentials`                           | `ALTER USER … PASSWORD` en PostgreSQL, actualizar el Secret en `techstore-data` con el mismo valor, `make k8s-deploy` (lo copia a los demás namespaces) y reiniciar servicios, Keycloak y el exporter. |
| `rabbitmq-credentials` y `-definitions-users`    | `rabbitmqctl change_password`, borrar ambos Secrets y `make k8s-deploy` con el nuevo valor (regenera el hash); reiniciar los cuatro servicios consumidores.                                            |
| `keycloak-credentials`, `keycloak-realm-secrets` | Cambiar las contraseñas en la consola de Keycloak (o el secreto del cliente `techstore-tests`) y actualizar el Secret, que solo se usa en el primer arranque y en las pruebas.                         |
| `grafana-admin`                                  | Borrar el Secret y `make k8s-deploy`; al no tener volumen, Grafana arranca con la nueva.                                                                                                               |
| CA (`techstore-ca` en `cert-manager`)            | `infra/certs/generate.sh` con una CA nueva, `make k8s-deploy` y borrar los Secrets `*-tls` para reemitirlos; todos los pods deben reiniciarse para confiar en ella.                                    |

En desarrollo, lo más simple para rotarlo todo es `make k8s-down && make k8s-up`: los Secrets se
generan de nuevo.

#### Mejoras pendientes

- **Cifrado en reposo**: k3s guarda los Secrets en su base (SQLite/etcd) en base64, sin cifrar.
  En un clúster real se activa `--secrets-encryption` (k3s) o un `EncryptionConfiguration` con
  KMS, y se rota la clave periódicamente.
- **Secrets como código**: hoy los crea un script. Con **Sealed Secrets** (el controlador
  descifra en el clúster recursos `SealedSecret` que sí se pueden versionar) o **SOPS** con age/KMS
  (ficheros cifrados en el repo, descifrados por el despliegue) quedarían auditados en git; con
  External Secrets Operator vendrían de un gestor externo (Vault, AWS Secrets Manager).

### Comprobación

`make k8s-security-check` trabaja sobre el estado real del clúster:

| Bloque          | Qué comprueba                                                                                                                                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Auditoría       | `enforce=restricted` en los 5 namespaces; `default-deny` completo; cada pod con política propia; ningún contenedor root, privilegiado o con capacidades; ninguna imagen `:latest`; nadie con la cuenta `default` ni token sin motivo; ninguna cuenta con `cluster-admin` ni permisos fuera de la lista |
| `auth can-i`    | Las cuentas de las aplicaciones (y `kong-config`) no pueden leer Secrets                                                                                                                                                                                                                               |
| Pods temporales | Un pod de `techstore-apps` sin permiso resuelve DNS pero no llega a PostgreSQL, RabbitMQ, Redis, Kong ni Order; un pod con permiso sí llega a PostgreSQL (control); un pod de otro namespace no llega a Kong, WAF, PostgreSQL, Keycloak ni Prometheus; por el Ingress todo responde 200                |
| Pod Security    | El API server rechaza un pod que corre como root en `techstore-apps`                                                                                                                                                                                                                                   |
| Secrets         | Nada sensible versionado; ningún valor secreto en logs ni en el repo                                                                                                                                                                                                                                   |

### Escaneo de imágenes (Trivy)

`make k8s-scan` escanea con Trivy (contenedor fijado por versión y digest, `TRIVY_IMAGE` en
`deploy/k8s/scripts/lib.sh`) las nueve imágenes propias del último `make k8s-build` y las de
terceros que usan los manifiestos, y deja los informes JSON y un resumen en
`deploy/k8s/.build/trivy/resumen.md`. Solo cuenta severidades HIGH y CRITICAL. Falla si una imagen
propia tiene un CRITICAL con versión corregida (`K8S_SCAN_FAIL_ON=none` lo desactiva); las de
terceros se informan sin fallar. En CI lo ejecuta el job `scan`, que publica el resumen como
artefacto.

Hallazgos del 2026-12-07 (entre paréntesis, los que ya tienen arreglo publicado):

| Imagen                                          | CRITICAL | HIGH    | Origen principal                                                 |
| ----------------------------------------------- | -------- | ------- | ---------------------------------------------------------------- |
| `techstore/*` (9 imágenes propias)              | 0        | 0       | —                                                                |
| `keycloak/keycloak:26.4.7`                      | 9 (9)    | 92 (91) | OpenJDK 21, Netty, BouncyCastle, FreeMarker, `keycloak-services` |
| `alpine/kubectl:1.35.0`                         | 4 (4)    | 84 (84) | OpenSSL, brotli, curl y la stdlib de Go 1.25.5                   |
| `rabbitmq:3.13-management-alpine`               | 2 (2)    | 81 (81) | OpenSSL 3.5.4, expat, Python 3.12                                |
| `postgres:16-alpine`                            | 1 (1)    | 39 (39) | stdlib de Go de `gosu`, libxml2, OpenSSL                         |
| `prometheuscommunity/postgres-exporter:v0.17.1` | 1 (1)    | 47 (47) | stdlib de Go 1.23.6, `golang.org/x/*`                            |
| `nginx/nginx-prometheus-exporter:1.4.2`         | 1 (1)    | 45 (45) | stdlib de Go 1.24.2, `golang.org/x/*`                            |
| `oliver006/redis_exporter:v1.74.0`              | 1 (1)    | 26 (26) | stdlib de Go 1.24.4                                              |
| `node:22-alpine` (solo etapa de build)          | 1 (1)    | 32 (32) | dependencias de npm (`cross-spawn`, `tar`, `pacote`)             |
| `owasp/modsecurity-crs:nginx-alpine`            | 0        | 9 (9)   | OpenSSL, busybox                                                 |
| `redis:7-alpine`                                | 0        | 7 (7)   | OpenSSL, busybox                                                 |
| `kong:3.9`                                      | 0        | 0       | —                                                                |

**Imágenes propias.** El primer escaneo dio 1 CRITICAL y 32 HIGH en las tres imágenes NestJS (todo
en las dependencias del propio npm que trae `node:22-alpine`) y 3 CRITICAL y 77 HIGH en las cuatro
SPA (paquetes Alpine de `nginx:1.27-alpine`: OpenSSL, brotli, curl, libxml2). Se corrigió en los
Dockerfiles: la etapa final de NestJS borra npm, npx, corepack y yarn (no se usan en ejecución) y
ambas ejecutan `apk upgrade --no-cache`. Las imágenes Go ya salían limpias (base distroless).

**Imágenes de terceros.** No se han cambiado: subir de versión afecta también a Compose y debe
acordarse. Por orden de prioridad:

1. **Keycloak 26.4.7 → 26.4.15 o superior** (misma rama): corrige los CRITICAL de
   `keycloak-services`, Netty y el JDK. Es el componente más expuesto, porque su login se publica.
2. **RabbitMQ 3.13 → una rama con soporte** (3.13 ya no recibe imágenes nuevas): sus CRITICAL son de
   OpenSSL. Solo es alcanzable desde los servicios, por TLS y con NetworkPolicy.
3. **Exporters y `alpine/kubectl`**: versiones más recientes compiladas con Go ≥ 1.24.13. Los
   exporters solo los alcanza Prometheus y `kubectl` corre en Jobs cortos sin puertos abiertos.
4. **`postgres:16-alpine`, `redis:7-alpine` y `owasp/modsecurity-crs:nginx-alpine`**: basta volver a
   descargar el tag (son tags móviles que ya publican los paquetes corregidos); conviene fijarlos
   por digest para que el escaneo sea reproducible. El CRITICAL de Postgres está en `gosu`, que
   solo se ejecuta al arrancar el contenedor.
5. **`node:22-alpine`** solo se usa para compilar; sus hallazgos no llegan a la imagen final.

Las NetworkPolicies y el nivel `restricted` reducen el alcance de estos hallazgos (ningún
componente con CRITICAL es accesible desde fuera salvo Keycloak), pero no los sustituyen.

## Escalado y resiliencia

Tres demos, cada una con un solo comando. Están pensadas para el overlay `dev`.

| Comando                  | Qué hace                                                                                          | Duración |
| ------------------------ | ------------------------------------------------------------------------------------------------- | -------- |
| `make k8s-demo-hpa`      | Carga con k6 sobre `POST /api/orders` y muestra cómo suben y bajan las réplicas.                  | ~10 min  |
| `make k8s-demo-rollout`  | Despliega una versión nueva de un servicio y hace rollback, con compras continuas y cero errores. | ~2 min   |
| `make k8s-demo-failover` | Detiene un nodo agent, sigue comprando, muestra los pods reprogramados y reinicia el nodo.        | ~3 min   |

### Autoescalado (HPA)

`deploy/k8s/base/apps/autoscaling.yaml` define un HorizontalPodAutoscaler para Order, Catalog y
Kong. Esos Deployments no fijan `replicas`: las gestiona el HPA.

| Componente | Mínimo | Máximo | Métrica                         |
| ---------- | ------ | ------ | ------------------------------- |
| Order      | 2      | 4      | CPU al 60 % de lo pedido (100m) |
| Catalog    | 2      | 4      | CPU al 60 % de lo pedido (50m)  |
| Kong       | 2      | 3      | CPU al 60 % de lo pedido (100m) |

- Los máximos están pensados para una laptop: a tope son 11 pods, unos 1,6 GiB de memoria pedida.
- `behavior`: al subir no hay ventana de estabilización y se añade como mucho 1 pod cada 30 s; al
  bajar se esperan 2 minutos de carga baja y se quita 1 pod por minuto. Un pico corto no hace
  oscilar las réplicas.
- La métrica viene de metrics-server (lo instala k3s). La alerta `HPAMaxedOut` avisa si un HPA
  lleva 10 minutos en su máximo.
- En el overlay `lite` el mínimo es 1 réplica.

`make k8s-demo-hpa` lanza `tests/load/orders.k6.js` (el mismo script de `make load`) desde un
contenedor que comparte la red del balanceador de k3d, así que entra por el mismo camino que el
navegador (Traefik → WAF → Kong). Imprime `kubectl get hpa` cada 15 s durante la carga y cada 30 s
después, hasta que las réplicas vuelven al mínimo. Variables: `RATE` (pedidos por segundo, 15) y
`DURATION` (3m). Falla si ningún HPA escala o si las réplicas no bajan.

Medido con los valores por defecto: Order pasó de 2 a 4 réplicas (CPU al 200–300 % de lo pedido) y
Kong de 2 a 3; Catalog se quedó en 2 (no superó el 50 %). k6 creó 2510 pedidos (13,8 por segundo)
sin ningún 5xx, con 178 respuestas 429 del límite de Kong y un p95 de 539 ms. Unos 4 minutos
después de terminar la carga, las réplicas habían vuelto al mínimo. En la verificación final
(2637 pedidos) hubo un único 5xx entre 2693 peticiones, mientras se añadían réplicas.

El arranque de un proceso Node gasta más CPU que su `request`, así que tras un despliegue Order
puede quedar unos minutos con réplicas de más. La demo espera a que los HPA vuelvan al mínimo
antes de lanzar la carga.

El límite de peticiones de Kong (300 por minuto y por IP de origen, contado en cada réplica) sigue
activo: Kong ve como origen cada pod del WAF, así que con 2 WAF y 2 Kong admite unos 20 pedidos/s.
Por encima, k6 recibe 429, que no cuentan como error del servicio.

### Actualización sin caída y rollback

Todos los Deployments comparten, por un parche en `deploy/k8s/base/kustomization.yaml`:

- `maxSurge: 1` y `maxUnavailable: 0`: primero arranca un pod nuevo y, solo cuando está Ready, se
  retira uno viejo. Nunca hay menos réplicas de las deseadas.
- `preStop` con la acción `sleep` de 10 s: Kubernetes quita el pod de los Endpoints a la vez que
  le pide parar, y durante unos segundos todavía le llegan peticiones. Con la pausa las atiende
  y después recibe SIGTERM.

Order necesitó dos cuidados más, encontrados al medir la demo (sin ellos fallaba un 11–15 % de las
compras durante la actualización):

- Un initContainer (`wait-network`) espera a que Inventory, Catalog, PostgreSQL y RabbitMQ acepten
  conexiones desde el pod. Las NetworkPolicies tardan unos segundos en aplicarse a la IP de un pod
  recién creado; si Order arrancaba antes, su conexión gRPC con Inventory quedaba sin respuesta,
  el cliente tardaba unos 20 s en reintentar y, mientras tanto, el pod estaba Ready y respondía 503.
- El cliente gRPC abre el canal con Inventory antes de que el servicio empiece a escuchar, para
  que la primera compra de un pod nuevo no pague la conexión dentro de su plazo de 3 s.

`make k8s-demo-rollout` etiqueta la imagen actual de un servicio (`K8S_DEMO_SERVICE`, por defecto
`order`) con el sufijo `-demo`, la importa en el clúster y hace `kubectl set image`. Mientras,
`deploy/k8s/tests/demo/buy-loop.mjs` lanza 2 compras por segundo por la entrada pública. Después
ejecuta `kubectl rollout undo` y comprueba que la imagen vuelve a ser la original. Falla si
cualquier compra da error o si queda un pedido en PENDING. Las compras usan un pago rechazado para
no gastar stock: la saga se ejecuta entera y compensa.

### Caída de un nodo

Qué se configuró para que la tienda aguante la pérdida de un nodo agent:

- **Dos réplicas de cada componente sin estado** en el overlay `dev`, repartidas entre nodos
  (`topologySpreadConstraints`).
- **`tolerationSeconds: 30`** para `not-ready` y `unreachable` en todos los Deployments (por
  defecto son 5 minutos): a los 30 s de marcarse el nodo como caído, sus pods se dan por perdidos
  y se crean en otro nodo.
- **Detección en 20 s**: `make k8s-up` crea el clúster con `node-monitor-grace-period=20s` (por
  defecto 50 s; variable `K8S_NODE_GRACE`). Hasta que el nodo pasa a NotReady, sus pods siguen en
  los Endpoints y parte del tráfico se envía a un nodo que ya no responde. Solo se aplica al crear
  el clúster: en uno existente hay que hacer `make k8s-down` y `make k8s-up`.
- **Tiempos de conexión cortos y reintentos en la entrada**: Traefik abandona a los 2 s una
  conexión con un pod del WAF que no responde y reintenta con otro; el WAF espera 3 s a Kong y
  Kong 2 s a los servicios, con reintentos.

`make k8s-demo-failover` elige el agent con menos piezas de una sola réplica (Traefik, CoreDNS y
Keycloak; `K8S_DEMO_NODE` para forzar otro) y, si aloja alguna, la mueve antes a otro nodo
(`cordon`, borrar el pod, `uncordon`). Después guarda y sube el stock, lanza una compra por segundo con pago
aprobado, hace `docker stop` del nodo, muestra cada 10 s el estado del nodo y los Deployments
incompletos, lista los pods creados en los otros nodos, hace `docker start` y resume el resultado.
Cada compra se intenta una sola vez: lo que cuenta como fallo es lo que vería un cliente sin
reintentos. Falla si alguna compra falla después de detectarse la caída, si queda un pedido en
PENDING o si el total de fallos supera el 15 % (`K8S_DEMO_MAX_FAILED_PERCENT`).

Resultados medidos el 2026-12-07 (laptop, overlay `dev`, 1 compra por segundo):

| Fase                                   | Duración | Compras aceptadas | Fallidas |
| -------------------------------------- | -------- | ----------------- | -------- |
| Antes de detener el nodo               | 17 s     | 16                | 0        |
| Nodo detenido, todavía `Ready`         | ~17 s    | 11                | 6        |
| Nodo `NotReady`, pods recreándose      | ~42 s    | 42                | 0        |
| Réplicas completas (y vuelta del nodo) | ~45 s    | 44                | 0        |

En total, 113 de 119 compras aceptadas (5 % de fallos) y las 113 terminaron en CONFIRMED. En
otras ejecuciones la ventana de detección dejó entre 6 y 18 fallos, casi todos 504 del WAF, cuyo
salto hacia Kong no reintenta. Antes de acortar la detección y los tiempos de conexión, la misma
prueba dejaba 42 fallos en 50 s. El número varía con qué réplicas tocaban al nodo detenido.

Dos hallazgos de las pruebas que conviene conocer:

- Si el nodo detenido aloja **Keycloak**, los pods que se recrean no pueden descargar las claves
  de firma (JWKS) hasta que Keycloak vuelve en otro nodo (unos 2 minutos) y responden 401. En esa
  prueba fallaron 18 compras más. La demo saca antes a Keycloak del nodo; la solución real son
  dos réplicas.
- Tras abortar la demo a medias, el nodo vuelve vacío. La demo lo detecta y reparte los pods
  antes de empezar, y al terminar siempre reinicia los Deployments para dejarlos repartidos.

### Qué sobrevive a la caída de un nodo y qué no

**Sobrevive (caída de un nodo agent):**

- Los componentes sin estado con 2 o más réplicas repartidas: WAF, Kong, los cinco servicios y
  los cuatro frontends. La réplica del otro nodo sigue atendiendo y la perdida se recrea en
  menos de dos minutos.
- Los pedidos en curso: los eventos están en RabbitMQ (colas durables) y en el Outbox de
  PostgreSQL. Si la réplica que procesaba un mensaje desaparece, RabbitMQ lo entrega a otra, y la
  idempotencia (`processed_events`) evita efectos duplicados.
- Keycloak, con matices: tiene una sola réplica. Si estaba en el nodo caído, se recrea en otro
  (su estado está en PostgreSQL), pero durante uno o dos minutos no se puede iniciar sesión. Las
  sesiones ya abiertas siguen comprando contra los pods que ya tenían las claves de firma en
  memoria; un pod recién creado no puede descargarlas y responde 401 hasta que Keycloak vuelve.

**No sobrevive sin interrupción:**

- **Los segundos previos a la detección.** Durante unos 20 s el nodo aún figura como Ready y parte
  de las peticiones se envía a pods que ya no existen. Un salto sin reintento (el WAF hacia Kong,
  Order hacia Catalog e Inventory) devuelve error al cliente.
- **PostgreSQL, RabbitMQ y Redis.** Tienen una sola réplica y un volumen `local-path`, que es un
  directorio del nodo server. Si cae ese nodo no se reprograman: quedan Pending hasta que vuelve
  y, mientras, no se puede comprar ni consultar el catálogo.
- **El plano de control.** Hay un solo server. Si cae, los pods de los agents siguen ejecutándose,
  pero nada se reprograma, el HPA no escala y `kubectl` no responde. En k3d, además, ese nodo
  aloja los datos.
- **Piezas únicas del sistema**: Traefik, CoreDNS y metrics-server tienen una réplica y la
  tolerancia por defecto de 5 minutos. Si el nodo caído aloja Traefik, la entrada se corta hasta
  que se recrea; si aloja CoreDNS, fallan las resoluciones de nombres nuevas. Por eso la demo
  las mueve a otro nodo antes de empezar.
- **Las conexiones SSE** abiertas contra una réplica de Notification del nodo caído se cortan; el
  navegador se reconecta a otra réplica.
- **El reparto de pods** no se rehace solo cuando el nodo vuelve: los pods se quedan donde se
  recrearon hasta el siguiente despliegue o un `kubectl rollout restart`.

**Cómo se resolvería en un entorno real:**

- **Datos replicados con operadores**: CloudNativePG (un primario y réplicas con failover
  automático), RabbitMQ Cluster Operator con colas quorum en 3 nodos y Redis con Sentinel o un
  operador. Cada réplica en un nodo distinto, con anti-afinidad.
- **Almacenamiento que no dependa de un nodo**: volúmenes replicados (Longhorn, Rook-Ceph) o discos
  de red del proveedor, para que un pod con estado pueda arrancar en otro nodo con sus datos.
- **Plano de control con 3 servers** (etcd embebido de k3s con quórum), detrás de un balanceador,
  de modo que la pérdida de uno no detenga la API.
- **Dos réplicas de Traefik, CoreDNS y Keycloak**, y reintentos con tiempos de conexión cortos en
  todos los saltos internos (o una malla de servicios que los aplique de forma uniforme).
- **Nodos en zonas distintas** y `topologySpreadConstraints` por zona, además de por nodo.

## Validación y CI

`make k8s-validate` (`deploy/k8s/scripts/validate.sh`) valida los manifiestos sin clúster:

1. `kustomize build` de `overlays/dev`, `overlays/lite` y `lite` con el componente de
   observabilidad (205, 150 y 205 recursos).
2. **kubeconform** en modo estricto contra los esquemas de Kubernetes 1.35 y de los CRD
   (cert-manager, Traefik, Prometheus Operator): 560 recursos válidos, 0 inválidos.
3. **kube-linter** con las comprobaciones por defecto más las de `deploy/k8s/.kube-linter.yaml`
   (imágenes sin `latest`, sin root, sin escalada de privilegios, raíz de solo lectura, recursos
   declarados, ServiceAccount propia, Services, NetworkPolicies y HPA que apuntan a algo que
   existe…): 0 errores. Las excepciones van anotadas en el propio recurso con su motivo: WAF,
   Keycloak y RabbitMQ escriben en su sistema de ficheros raíz, y las políticas de los pods que
   crea el chart de Prometheus no encuentran su pod en los manifiestos.

Las herramientas se ejecutan como contenedores con versión fijada.

En GitHub Actions (`.github/workflows/ci.yml`):

| Job             | Cuándo                   | Qué hace                                                                                              |
| --------------- | ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `k8s-manifests` | Cada push y pull request | Comprueba que las NetworkPolicies versionadas son las que genera la matriz y ejecuta `validate.sh`.   |
| `scan`          | Cada push y pull request | Trivy sobre las imágenes propias y las de terceros; falla por un CRITICAL con arreglo en las propias. |
| `k8s-smoke`     | Manual (`Run workflow`)  | Crea el clúster k3d en el runner, despliega `dev` y corre `k8s-test` y `k8s-security-check`.          |

`k8s-smoke` es opcional porque tarda unos 30 minutos y ocupa casi toda la memoria de un runner
estándar. Está definido pero **no se ha ejecutado todavía en GitHub**: solo se puede lanzar a mano
desde la rama por defecto. Lo que hace es lo mismo que la verificación local de abajo.

## Resultados de la verificación final

Verificación desde cero del 2026-12-07 sobre el commit que se fusiona, en una laptop con Windows 11
y Docker Desktop (WSL2, ~11,5 GiB), overlay `dev`:

```bash
make k8s-down && make k8s-up && make k8s-build && make k8s-deploy && make k8s-test
make k8s-security-check && make k8s-data-test && make k8s-edge-test && make k8s-monitor-test
make k8s-demo-rollout && make k8s-demo-failover && make k8s-demo-hpa
```

| Comprobación                                                                                                                     | Resultado    |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `make k8s-down`, `k8s-up`, `k8s-build`, `k8s-deploy` (clúster nuevo, todo desplegado)                                            | ✅           |
| `make k8s-test`: pods sanos y endurecidos, entrada, saga, réplicas, app móvil y Playwright                                       | ✅           |
| `make k8s-security-check`: NetworkPolicies con pods temporales, sin root, sin `:latest`, RBAC, Secrets                           | ✅           |
| `make k8s-data-test`: TLS verificado en PostgreSQL, RabbitMQ y Redis; rechazo sin la CA                                          | ✅           |
| `make k8s-edge-test`: HTTP → HTTPS, cabeceras, login PKCE, 401 sin token, 403 del WAF                                            | ✅           |
| `make k8s-monitor-test`: targets en `up` por HTTPS con la CA, reglas, dashboards con datos                                       | ✅           |
| `make k8s-demo-rollout`: 159 compras durante la actualización y el rollback de Order, 0 errores                                  | ✅           |
| `make k8s-demo-failover`: 118 de 136 compras aceptadas con un nodo detenido (18 fallidas)                                        | ✅           |
| `make k8s-demo-hpa`: réplicas totales de 6 a 9 bajo carga y de vuelta a 6; 2637 pedidos creados y 1 error 5xx de 2693 peticiones | ✅           |
| `make k8s-validate`: kustomize (3 variantes), kubeconform (560 recursos válidos), kube-linter (0 errores)                        | ✅           |
| `make k8s-scan`: imágenes propias con 0 CRITICAL y 0 HIGH                                                                        | ✅ (paso K6) |

Detalle de la caída de un nodo en esta ejecución: nodo detenido en el segundo 16 del bucle · NotReady en el 45 · réplicas completas en el 92.

| Fase                         | Resultado                 |
| ---------------------------- | ------------------------- |
| Hasta detectar el nodo caído | 11 aceptadas, 18 fallidas |
| Mientras se recrean los pods | 47 aceptadas, 0 fallidas  |
| Con las réplicas completas   | 45 aceptadas, 0 fallidas  |

Estado final de los pedidos de esa demo: `{"CONFIRMED":118}`.

No verificado en esta pasada: `make k8s-alert-test` (probado en el paso K5), el overlay `lite`
desplegado (solo se valida su `kustomize build`), el modo LAN (`PUBLIC_HOST` con una IP), la caída
del nodo server y el job `k8s-smoke` en GitHub Actions.
