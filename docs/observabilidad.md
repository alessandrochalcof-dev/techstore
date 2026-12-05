# Observabilidad de TechStore

Métricas con Prometheus, alertas con Alertmanager y dashboards en Grafana. Las trazas (Jaeger) y
los logs JSON con `correlationId` se describen en el README.

```
servicios / Kong / Keycloak / RabbitMQ / exporters ──(HTTPS, red interna)──► Prometheus
Prometheus ──reglas──► Alertmanager ──webhook HTTPS──► alert-logger (JSON + correo simulado)
Prometheus ◄── Grafana (4 dashboards provisionados + visión general)
```

| Pieza        | Dónde                                                                                     | Acceso (solo desarrollo)           |
| ------------ | ----------------------------------------------------------------------------------------- | ---------------------------------- |
| Prometheus   | `infra/prometheus/prometheus.yml`, reglas en `infra/prometheus/rules/`                    | http://localhost:9090              |
| Alertmanager | `infra/alertmanager/alertmanager.yml`                                                     | https://localhost:9093 (CA local)  |
| alert-logger | `infra/observability/alert-logger.mjs`                                                    | `docker compose logs alert-logger` |
| Grafana      | `infra/observability/grafana/` (datasource y dashboards provisionados)                    | http://localhost:3300              |
| Exporters    | postgres-exporter, redis-exporter, waf-exporter (stub_status), waf-log-exporter, cAdvisor | solo red interna                   |

`/metrics` nunca es accesible desde afuera: el WAF y Kong responden 404 y los exporters no
publican puertos (ver README, "Observabilidad").

## Métricas

Todas las métricas propias llevan el prefijo `techstore_` y la etiqueta `service`.

### RED (todas las peticiones HTTP y gRPC)

| Métrica                                   | Tipo       | Etiquetas                                            |
| ----------------------------------------- | ---------- | ---------------------------------------------------- |
| `techstore_http_requests_total`           | counter    | `service, method, route, status, client_platform`    |
| `techstore_http_request_duration_seconds` | histograma | las mismas                                           |
| `techstore_grpc_requests_total`           | counter    | `service, method, code, client_platform` (inventory) |
| `techstore_grpc_request_duration_seconds` | histograma | las mismas                                           |

- `route` es la plantilla de la ruta (`/api/orders/:id`), nunca la URL concreta.
- `client_platform` sale de la cabecera `X-Client-Platform` y se valida contra una **lista
  cerrada**: `web`, `android`, `ios` o `unknown`. Cualquier otro valor, o la cabecera ausente,
  cuenta como `unknown`, para que un cliente no pueda crear series nuevas. La web envía `web` en
  cada llamada (`packages/session`); la app móvil enviará `android` o `ios`.
- `/health` y `/metrics` no se miden.

### Negocio

| Métrica                                       | Tipo       | Servicio  | Qué cuenta                                                                      |
| --------------------------------------------- | ---------- | --------- | ------------------------------------------------------------------------------- |
| `techstore_orders_created_total`              | counter    | order     | Pedidos creados (PENDING) por `client_platform`                                 |
| `techstore_order_status_changes_total`        | counter    | order     | Transiciones por `status` y `cause` (evento que la provocó)                     |
| `techstore_orders`                            | gauge      | order     | Pedidos por `status`, leídos de `orders_db` en cada scrape                      |
| `techstore_orders_pending_stuck`              | gauge      | order     | Pedidos en PENDING desde hace más de 5 min                                      |
| `techstore_orders_pending_oldest_age_seconds` | gauge      | order     | Antigüedad del PENDING más antiguo                                              |
| `techstore_order_confirmation_seconds`        | histograma | order     | Segundos de PENDING a CONFIRMED                                                 |
| `techstore_payments_total`                    | counter    | payment   | Cobros simulados por `result` (`approved` o `failed`)                           |
| `techstore_stock_reservations_total`          | counter    | inventory | Reservas por `result` (`reserved` o `failed`)                                   |
| `techstore_events_published_total`            | counter    | todos     | Eventos publicados por `routing_key` y `result` (`ok` o `error`)                |
| `techstore_events_consumed_total`             | counter    | todos     | Eventos consumidos por `queue`, `routing_key` y `result` (`ok`, `retry`, `dlq`) |
| `techstore_waf_responses_total`               | counter    | waf       | Respuestas del WAF por `status` (403 = bloqueo de ModSecurity)                  |

Detalles:

- Los contadores de negocio se incrementan **después del commit** de la transacción, así que un
  reintento no cuenta dos veces. Las reentregas que el consumidor reconoce como duplicadas
  tampoco cuentan.
- Las series de resultados conocidos (cancelado, fallido, cada plataforma) existen desde el
  arranque con valor 0, para que paneles y alertas no queden vacíos.

### Infraestructura

- **Kong**: `kong_http_requests_total`, `kong_request_latency_ms`.
- **Keycloak**: `keycloak_user_events_total{event, error}` (logins correctos y fallidos) y
  métricas de la JVM.
- **RabbitMQ**: `rabbitmq_detailed_queue_messages{queue}`.
- **PostgreSQL**: `pg_up`, `pg_stat_activity_count`, `pg_settings_max_connections`.
- **Redis**: `redis_up`, `redis_memory_used_bytes`.
- **WAF**: `nginx_*` (conexiones).
- **Contenedores** (cAdvisor): `container_cpu_usage_seconds_total`,
  `container_memory_working_set_bytes`.

## Reglas de grabación (`rules/recording.yml`)

- **RED por servicio**: `service:techstore_requests:rate5m`,
  `service:techstore_request_errors:ratio_rate5m` y
  `service:techstore_request_latency_seconds:p95_5m`. Unen HTTP con el gRPC de inventory.
- **Por plataforma**: `client_platform:techstore_requests:rate5m` y
  `client_platform:techstore_request_errors:rate5m`.
- **Negocio**: incrementos de 1 h, `techstore:payments_failed:ratio_rate10m` y p95 de la
  confirmación.

## Alertas (`rules/alerts.yml`)

| Alerta                       | Condición                                                              | `for` | Severidad |
| ---------------------------- | ---------------------------------------------------------------------- | ----- | --------- |
| ServiceDown                  | `up == 0`, o un servicio sin ninguna réplica (`absent(up{service=…})`) | 1m    | critical  |
| PostgresDown                 | `pg_up == 0` o el exporter no responde                                 | 1m    | critical  |
| PostgresConnectionsNearLimit | conexiones > 80 % de `max_connections`                                 | 5m    | warning   |
| HighErrorRate                | 5xx > 5 % de las peticiones de un servicio (con tráfico mínimo)        | 5m    | warning   |
| HighLatencyP95               | p95 > 1 s en un servicio                                               | 5m    | warning   |
| DLQNotEmpty                  | alguna cola `*.dlq` con mensajes                                       | 1m    | warning   |
| RabbitQueueBacklog           | cola de trabajo con > 50 mensajes y creciendo (`deriv` > 0 en 10 min)  | 10m   | warning   |
| OrdersStuckPending           | algún pedido en PENDING desde hace más de 5 min                        | 1m    | warning   |
| PaymentFailureSpike          | > 50 % de cobros fallidos y al menos 5 fallos en 10 min                | 5m    | warning   |
| WafBlockSpike                | > 20 respuestas 403 del WAF en 5 min                                   | 2m    | warning   |
| KeycloakLoginFailuresSpike   | > 10 logins fallidos en 5 min                                          | 2m    | warning   |

**Por qué `absent()` en ServiceDown.** Los servicios se descubren por el DNS de Docker para
recoger todas las réplicas. Con el contenedor parado, el nombre deja de resolver y el target
desaparece, así que no queda ninguna serie `up` con valor 0. Por eso la regla comprueba también
que exista `up` para cada servicio.

### Alertmanager

- **Agrupación**: por `alertname` y `service`, con `group_wait` de 10 s, `group_interval` de 1 min
  y `repeat_interval` de 4 h.
- **Inhibiciones**:
  - Mientras ServiceDown está activa para un servicio, se silencian su HighErrorRate y su
    HighLatencyP95, que son consecuencia de la caída.
  - Mientras PostgresDown está activa, se silencian todas las alertas `warning`.
- **Receptor**: un webhook HTTPS (validado con la CA local) hacia **alert-logger**, que escribe
  cada alerta (firing y resolved) como una línea JSON con su `correlationId`.
- **Correo simulado**: alert-logger escribe además una línea `correo simulado` con el
  destinatario (`ALERT_EMAIL_TO`) y el asunto. No se envía ningún correo. Para enviarlos de
  verdad bastaría añadir un `email_configs` con un SMTP al receptor de Alertmanager.

## Dashboards (Grafana, carpeta TechStore)

| UID                   | Contenido                                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `techstore-red`       | Rate, errores y latencia p95 por servicio y por `client_platform`; servicio × plataforma; códigos en Kong                                                   |
| `techstore-negocio`   | Embudo (creados → stock reservado → pago aprobado → confirmado), pedidos por estado, PENDING→CONFIRMED p50/p95, plataformas, causas de cancelación, eventos |
| `techstore-infra`     | Estado de los targets, PostgreSQL, RabbitMQ (colas, DLQ, conexiones), Redis y contenedores (CPU y memoria)                                                  |
| `techstore-seguridad` | Bloqueos del WAF, respuestas por código, logins de Keycloak correctos y fallidos, 401/403/429 en Kong y en los servicios, alertas activas                   |
| `techstore-overview`  | Visión general previa (página de inicio)                                                                                                                    |

## Cómo se prueba

| Comando              | Qué comprueba                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make prom-check`    | `promtool check config`, `promtool check rules` y `amtool check-config` (también en CI)                                                                                 |
| `make metrics-check` | Todos los targets de Prometheus en `up`                                                                                                                                 |
| `make metrics-e2e`   | Compra con `X-Client-Platform: android` y comprueba que suben los contadores; una plataforma desconocida cuenta como `unknown`; cada panel de RED y Negocio tiene datos |
| `make alert-test`    | Detiene Inventory, espera ServiceDown activa en Alertmanager y registrada en alert-logger, y vuelve a levantarlo (unos 2 min)                                           |

## 10 consultas PromQL para la defensa

1. **Peticiones/s por servicio (RED: rate)**
   ```promql
   sum by (service) (rate(techstore_http_requests_total[5m]))
   ```
2. **Porcentaje de errores 5xx por servicio (RED: errors)**
   ```promql
   sum by (service) (rate(techstore_http_requests_total{status=~"5.."}[5m]))
     / sum by (service) (rate(techstore_http_requests_total[5m]))
   ```
3. **Latencia p95 por servicio (RED: duration)**
   ```promql
   histogram_quantile(0.95, sum by (service, le) (rate(techstore_http_request_duration_seconds_bucket[5m])))
   ```
4. **Tráfico por plataforma: web frente a móvil**
   ```promql
   sum by (client_platform) (rate(techstore_http_requests_total[5m]))
   ```
5. **Embudo de la última hora**
   ```promql
   sum(increase(techstore_orders_created_total[1h]))
   sum(increase(techstore_payments_total{result="approved"}[1h]))
   sum(increase(techstore_order_status_changes_total{status="CONFIRMED"}[1h]))
   ```
6. **Tasa de conversión: confirmados sobre creados**
   ```promql
   sum(increase(techstore_order_status_changes_total{status="CONFIRMED"}[1h]))
     / sum(increase(techstore_orders_created_total[1h]))
   ```
7. **Tiempo de la saga, de PENDING a CONFIRMED (p95)**
   ```promql
   histogram_quantile(0.95, sum by (le) (rate(techstore_order_confirmation_seconds_bucket[15m])))
   ```
8. **Eventos por routing key (publicados frente a consumidos)**
   ```promql
   sum by (routing_key) (rate(techstore_events_published_total{result="ok"}[5m]))
   sum by (routing_key) (rate(techstore_events_consumed_total{result="ok"}[5m]))
   ```
9. **Mensajes en las DLQ**
   ```promql
   sum by (queue) (rabbitmq_detailed_queue_messages{queue=~".+\\.dlq"})
   ```
10. **Seguridad: bloqueos del WAF y logins fallidos en 5 minutos**
    ```promql
    sum(increase(techstore_waf_responses_total{status="403"}[5m]))
    sum by (error) (increase(keycloak_user_events_total{event="login", error!=""}[5m]))
    ```

Extra: `ALERTS{alertstate="firing"}` muestra las alertas activas desde Prometheus.
