#!/usr/bin/env python3
"""Genera las NetworkPolicies de TechStore a partir de la matriz de flujos permitidos.

La matriz (FLOWS) es la única fuente: de ella salen los manifiestos y la tabla de
docs/kubernetes.md. Uso, desde la raíz del repo:  python deploy/k8s/tools/netpol.py
Cada namespace recibe `default-deny` (entrada y salida) y `allow-dns`; después, una política
por componente con exactamente sus flujos de entrada y de salida.
"""
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
EDGE, APPS, DATA, IDENT, MON = "techstore-edge", "techstore-apps", "techstore-data", "techstore-identity", "monitoring"
TRAEFIK = ("kube-system", "traefik")
PROM = (MON, "prometheus")
APISERVER = ("@", "apiserver")  # API de Kubernetes: fuera de la red de pods, puerto 6443
NODES = ("@", "nodes")  # kubelet y node-exporter en la IP de cada nodo
ANY = ("@", "any")  # cualquier origen (webhook de admisión llamado por el API server)
FRONTENDS = ["shell", "mfe-catalog", "mfe-cart", "mfe-orders"]
MIGRATIONS = ["migrate-catalog", "migrate-inventory", "migrate-order", "migrate-payment"]

# (origen, destino, puertos, motivo). Origen y destino: (namespace, componente o lista).
BASE = [
    (TRAEFIK, (EDGE, "waf"), [8443], "Ingress → WAF (único punto de entrada)"),
    ((EDGE, "waf"), (APPS, "kong"), [8000, 9080], "WAF → Kong (REST y gRPC)"),
    ((EDGE, "waf"), (APPS, FRONTENDS), [8443], "WAF → Shell y microfrontends"),
    ((APPS, "kong"), (APPS, "catalog"), [8080], "Kong → Catalog"),
    ((APPS, "kong"), (APPS, ["order", "notification"]), [3000], "Kong → Order y Notification"),
    ((APPS, "kong"), (APPS, "inventory"), [50051], "Kong → Inventory (gRPC)"),
    ((APPS, "kong"), (IDENT, "keycloak"), [8443], "Kong → Keycloak (userinfo)"),
    ((APPS, "kong-config"), (IDENT, "keycloak"), [8443], "Job kong-config → Keycloak (clave pública)"),
    ((APPS, "kong-config"), APISERVER, [6443], "Job kong-config → API (ConfigMap kong-declarative)"),
    ((APPS, ["catalog", "inventory", "order", "notification"]), (IDENT, "keycloak"), [8443], "Servicios → Keycloak (JWKS)"),
    ((APPS, ["catalog", "inventory", "order", "payment", "seed-catalog", "seed-inventory"]), (DATA, "postgres"), [5432], "Servicios y seed → PostgreSQL"),
    ((APPS, ["inventory", "order", "payment", "notification"]), (DATA, "rabbitmq"), [5671], "Servicios → RabbitMQ (amqps)"),
    ((APPS, ["catalog", "notification", "seed-catalog"]), (DATA, "redis"), [6379], "Catalog y Notification → Redis"),
    ((APPS, "order"), (APPS, "inventory"), [50051], "Order → Inventory (gRPC CheckStock)"),
    ((APPS, ["order", "inventory", "seed-inventory"]), (APPS, "catalog"), [8080], "Order e Inventory → Catalog"),
    ((DATA, MIGRATIONS), (DATA, "postgres"), [5432], "Jobs de migración → PostgreSQL"),
    (TRAEFIK, (IDENT, "keycloak"), [8443], "Ingress → Keycloak (login OIDC)"),
    ((IDENT, "keycloak"), (DATA, "postgres"), [5432], "Keycloak → PostgreSQL"),
]

OBSERVABILITY = [
    (PROM, (APPS, "catalog"), [8080], "Prometheus → /metrics de Catalog"),
    (PROM, (APPS, "inventory"), [8081], "Prometheus → /metrics de Inventory"),
    (PROM, (APPS, ["order", "payment", "notification"]), [3000], "Prometheus → /metrics de los servicios NestJS"),
    (PROM, (APPS, "kong"), [8100], "Prometheus → Status API de Kong"),
    (PROM, (IDENT, "keycloak"), [9000], "Prometheus → métricas de Keycloak"),
    (PROM, (DATA, "rabbitmq"), [15691], "Prometheus → métricas de RabbitMQ"),
    (PROM, (DATA, "postgres-exporter"), [9187], "Prometheus → postgres-exporter"),
    (PROM, (DATA, "redis-exporter"), [9121], "Prometheus → redis-exporter"),
    (PROM, (EDGE, "waf"), [9113], "Prometheus → exporter del WAF"),
    (PROM, (EDGE, "waf-log-exporter"), [9114], "Prometheus → waf-log-exporter"),
    (PROM, (MON, "alertmanager"), [9093, 8080], "Prometheus → Alertmanager (alertas y métricas)"),
    (PROM, (MON, "grafana"), [3000], "Prometheus → métricas de Grafana"),
    (PROM, (MON, "kube-state-metrics"), [8080], "Prometheus → kube-state-metrics"),
    (PROM, (MON, "kube-prometheus-stack-prometheus-operator"), [10250], "Prometheus → métricas del operador"),
    (PROM, (MON, "prometheus"), [9090, 8080], "Prometheus → sí mismo"),
    (PROM, NODES, [10250, 9100], "Prometheus → kubelet y node-exporter de cada nodo"),
    (PROM, APISERVER, [6443], "Prometheus → API (descubrimiento de targets)"),
    ((EDGE, "waf"), (EDGE, "waf-log-exporter"), ["5514/UDP"], "WAF → waf-log-exporter (syslog)"),
    ((DATA, "postgres-exporter"), (DATA, "postgres"), [5432], "postgres-exporter → PostgreSQL"),
    ((DATA, "redis-exporter"), (DATA, "redis"), [6379], "redis-exporter → Redis"),
    ((MON, "alertmanager"), (MON, "alert-logger"), [8443], "Alertmanager → webhook alert-logger"),
    ((MON, "grafana"), (MON, "prometheus"), [9090], "Grafana → Prometheus (consultas)"),
    ((MON, ["grafana", "kube-state-metrics", "kube-prometheus-stack-prometheus-operator"]), APISERVER, [6443], "Grafana (sidecars), kube-state-metrics y operador → API"),
    (ANY, (MON, "kube-prometheus-stack-prometheus-operator"), [10250], "API server → webhook de admisión del operador"),
]

POD_CIDR, SERVICE_CIDR = "10.42.0.0/16", "10.43.0.0/16"


def names(x):
    return x if isinstance(x, list) else [x]


def selector(component, indent):
    pad = " " * indent
    return f"{pad}matchLabels:\n{pad}  app.kubernetes.io/name: {component}\n"


def port_lines(ports, indent):
    pad = " " * indent
    out = f"{pad}ports:\n"
    for p in ports:
        proto, port = ("UDP", p.split("/")[0]) if isinstance(p, str) else ("TCP", p)
        out += f"{pad}  - protocol: {proto}\n{pad}    port: {port}\n"
    return out


def peer(ns, component, same_ns):
    """Par de una regla (from/to)."""
    if ns == "@":
        if component == "any":
            return "        - ipBlock:\n            cidr: 0.0.0.0/0\n"
        # Fuera de la red de pods y de Services: las IP de los nodos (API server, kubelet).
        return f"        - ipBlock:\n            cidr: 0.0.0.0/0\n            except: [{POD_CIDR}, {SERVICE_CIDR}]\n"
    out = ""
    if not same_ns:
        out += f"        - namespaceSelector:\n            matchLabels:\n              kubernetes.io/metadata.name: {ns}\n          podSelector:\n"
    else:
        out += "        - podSelector:\n"
    return out + selector(component, 12)


# Pods que crea el chart kube-prometheus-stack, no estos manifiestos: kube-linter no los ve y
# daría la política por huérfana.
HELM_PODS = {"prometheus", "alertmanager", "grafana", "kube-state-metrics", "kube-prometheus-stack-prometheus-operator"}


def helm_note(component):
    if component not in HELM_PODS:
        return ""
    return '  annotations:\n    ignore-check.kube-linter.io/dangling-networkpolicy: "los pods los crea el chart kube-prometheus-stack"\n'


def render(flows, suffix, header):
    ingress, egress = defaultdict(list), defaultdict(list)
    for src, dst, ports, why in flows:
        for s in names(src[1]):
            for d in names(dst[1]):
                if dst[0] != "@" and dst[0] != "kube-system":
                    ingress[(dst[0], d)].append((src[0], s, ports, why))
                if src[0] not in ("@", "kube-system"):
                    egress[(src[0], s)].append((dst[0], d, ports, why))
    docs = []
    for ns, component in sorted(set(ingress) | set(egress)):
        types = [t for t, m in (("Ingress", ingress), ("Egress", egress)) if (ns, component) in m]
        doc = f"apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: {component}{suffix}\n  namespace: {ns}\n{helm_note(component)}spec:\n  podSelector:\n{selector(component, 4)}  policyTypes: [{', '.join(types)}]\n"
        for key, field, table in (("ingress", "from", ingress), ("egress", "to", egress)):
            rules = table.get((ns, component))
            if not rules:
                continue
            doc += f"  {key}:\n"
            for peer_ns, peer_name, ports, why in rules:
                doc += f"    # {why}\n    - {field}:\n{peer(peer_ns, peer_name, peer_ns == ns)}{port_lines(ports, 6)}"
        docs.append(doc)
    return header + "---\n".join(docs)


def defaults(namespaces):
    docs = []
    for ns in namespaces:
        docs.append(f"""# Denegar por defecto: ningún pod de {ns} recibe ni inicia conexiones salvo lo que
# permitan las políticas siguientes.
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny
  namespace: {ns}
spec:
  podSelector: {{}}
  policyTypes: [Ingress, Egress]
---
# Resolución de nombres: todos los pods pueden consultar a CoreDNS (y solo a CoreDNS).
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns
  namespace: {ns}
spec:
  podSelector: {{}}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - protocol: UDP
          port: 53
        - protocol: TCP
          port: 53
""")
    return "---\n".join(docs)


def table(flows):
    def cell(x):
        if x[0] == "@":
            return {"apiserver": "API de Kubernetes", "nodes": "nodos (kubelet, node-exporter)", "any": "cualquiera"}[x[1]]
        if x == TRAEFIK:
            return "Ingress (Traefik, `kube-system`)"
        return ", ".join(names(x[1])) + f" (`{x[0].replace('techstore-', '')}`)"

    rows = ["| Origen | Destino | Puertos | Motivo |", "| --- | --- | --- | --- |"]
    for src, dst, ports, why in flows:
        rows.append(f"| {cell(src)} | {cell(dst)} | {', '.join(str(p) for p in ports)} | {why} |")
    return "\n".join(rows)


GENERATED = "# GENERADO por deploy/k8s/tools/netpol.py a partir de la matriz de flujos: no editar a mano.\n"

if __name__ == "__main__":
    base = GENERATED + "# NetworkPolicies de TechStore: denegar todo (entrada y salida) en cada namespace, DNS, y una\n# política por componente con solo sus flujos. Matriz completa en docs/kubernetes.md.\n"
    base += defaults([EDGE, APPS, DATA, IDENT, MON]) + "---\n" + render(BASE, "", "")
    (ROOT / "deploy/k8s/base/network-policies.yaml").write_text(base, encoding="utf-8", newline="\n")
    obs = GENERATED + "# Flujos que añade la observabilidad: Prometheus → /metrics de cada componente, exporters,\n# Alertmanager → alert-logger y Grafana → Prometheus. Se suman a las políticas de base.\n"
    obs += render(OBSERVABILITY, "-observability", "")
    (ROOT / "deploy/k8s/components/observability/network-policies.yaml").write_text(obs, encoding="utf-8", newline="\n")
    (ROOT / "deploy/k8s/.build").mkdir(exist_ok=True)
    (ROOT / "deploy/k8s/.build/netpol-matrix.md").write_text(
        "### Base\n\n" + table(BASE) + "\n\n### Con observabilidad\n\n" + table(OBSERVABILITY) + "\n", encoding="utf-8", newline="\n")
    print("NetworkPolicies:", base.count("kind: NetworkPolicy"), "de base y", obs.count("kind: NetworkPolicy"), "de observabilidad")
