// Auditoría estática del clúster para `make k8s-security-check`: lee el estado real con kubectl
// (no los manifiestos) y comprueba Pod Security, usuario de los contenedores, tags de imagen,
// NetworkPolicies por defecto y permisos de las ServiceAccounts. Sale con 1 si algo falla.
import { execFileSync } from 'node:child_process';

const CONTEXT = process.env.KUBE_CONTEXT ?? 'k3d-techstore';
const APP_NAMESPACES = ['techstore-edge', 'techstore-apps', 'techstore-data', 'techstore-identity'];
const NAMESPACES = [...APP_NAMESPACES, 'monitoring'];
// Únicas ServiceAccounts de aplicación con permisos: el Job que publica la configuración de Kong.
const ALLOWED_BINDINGS = new Set(['techstore-apps/kong-config']);
// Componentes de kube-prometheus-stack que hablan con la API (descubrimiento, sidecars, estado).
const MONITORING_API_CLIENTS = /^kps-(prometheus|grafana|kube-state-metrics|operator)$/;

const get = (...args) =>
  JSON.parse(
    execFileSync('kubectl', ['--context', CONTEXT, 'get', ...args, '-o', 'json'], {
      maxBuffer: 256 * 1024 * 1024,
    }).toString(),
  ).items;

let failed = 0;
function check(title, problems) {
  if (problems.length === 0) return console.log(`[k8s] OK    ${title}`);
  failed += 1;
  console.log(`[k8s] FALLO ${title}`);
  for (const p of problems) console.log(`[k8s]         - ${p}`);
}

const namespaces = get('namespaces').filter((n) => NAMESPACES.includes(n.metadata.name));
const pods = NAMESPACES.flatMap((ns) => get('pods', '-n', ns));
const policies = NAMESPACES.flatMap((ns) => get('networkpolicies', '-n', ns));
const containersOf = (pod) => [
  ...(pod.spec.initContainers ?? []),
  ...pod.spec.containers,
  ...(pod.spec.ephemeralContainers ?? []),
];
const id = (pod, c) => `${pod.metadata.namespace}/${pod.metadata.name}${c ? ` (${c.name})` : ''}`;

check(
  `Pod Security Standards: ${NAMESPACES.length} namespaces con enforce=restricted`,
  namespaces
    .filter((n) => n.metadata.labels?.['pod-security.kubernetes.io/enforce'] !== 'restricted')
    .map(
      (n) =>
        `${n.metadata.name}: enforce=${n.metadata.labels?.['pod-security.kubernetes.io/enforce'] ?? 'sin etiqueta'}`,
    )
    .concat(namespaces.length === NAMESPACES.length ? [] : ['faltan namespaces']),
);

check(
  'NetworkPolicies: default-deny de entrada y salida en cada namespace',
  NAMESPACES.filter((ns) => {
    const deny = policies.find(
      (p) => p.metadata.namespace === ns && p.metadata.name === 'default-deny',
    );
    return !(
      deny &&
      Object.keys(deny.spec.podSelector).length === 0 &&
      ['Ingress', 'Egress'].every((t) => deny.spec.policyTypes.includes(t)) &&
      !deny.spec.ingress &&
      !deny.spec.egress
    );
  }).map((ns) => `${ns}: sin default-deny completo`),
);

// Todo pod en ejecución debe tener, además del default-deny, una política propia que lo seleccione.
const selects = (policy, pod) =>
  policy.metadata.namespace === pod.metadata.namespace &&
  Object.keys(policy.spec.podSelector.matchLabels ?? {}).length > 0 &&
  Object.entries(policy.spec.podSelector.matchLabels).every(
    ([k, v]) => pod.metadata.labels?.[k] === v,
  );
const running = pods.filter((p) => p.status.phase === 'Running');
check(
  `NetworkPolicies: cada pod tiene una política propia (${running.length} pods, ${policies.length} políticas)`,
  running
    // rabbitmq, redis y postgres solo reciben; los frontends también: basta con que exista una.
    .filter((pod) => !policies.some((policy) => selects(policy, pod)))
    .map((pod) => id(pod)),
);

const rootProblems = [];
for (const pod of pods) {
  for (const c of containersOf(pod)) {
    const sc = { ...pod.spec.securityContext, ...c.securityContext };
    if (sc.runAsNonRoot !== true) rootProblems.push(`${id(pod, c)}: sin runAsNonRoot`);
    if (sc.runAsUser === 0) rootProblems.push(`${id(pod, c)}: runAsUser 0`);
    if (c.securityContext?.privileged) rootProblems.push(`${id(pod, c)}: privileged`);
    if (c.securityContext?.allowPrivilegeEscalation !== false)
      rootProblems.push(`${id(pod, c)}: permite escalada de privilegios`);
    if (!(c.securityContext?.capabilities?.drop ?? []).includes('ALL'))
      rootProblems.push(`${id(pod, c)}: no descarta todas las capacidades`);
  }
  if (pod.spec.hostNetwork || pod.spec.hostPID || pod.spec.hostIPC)
    rootProblems.push(`${id(pod)}: usa namespaces del nodo`);
}
const containerCount = pods.reduce((n, p) => n + containersOf(p).length, 0);
check(
  `ningún contenedor corre como root (${containerCount} contenedores en ${pods.length} pods)`,
  rootProblems,
);

const images = new Set(pods.flatMap((p) => containersOf(p).map((c) => c.image)));
check(
  `ninguna imagen usa :latest ni va sin tag (${images.size} imágenes distintas)`,
  [...images].filter((image) => {
    const ref = image.split('@')[0];
    const tag =
      ref.includes(':') && !ref.split(':').at(-1).includes('/') ? ref.split(':').at(-1) : '';
    return (!tag && !image.includes('@sha256:')) || tag === 'latest';
  }),
);

const serviceAccounts = new Map(
  NAMESPACES.flatMap((ns) => get('serviceaccounts', '-n', ns)).map((sa) => [
    `${sa.metadata.namespace}/${sa.metadata.name}`,
    sa,
  ]),
);
const saProblems = [];
for (const pod of pods) {
  const ns = pod.metadata.namespace;
  const name = pod.spec.serviceAccountName ?? 'default';
  const mounts =
    pod.spec.automountServiceAccountToken ??
    serviceAccounts.get(`${ns}/${name}`)?.automountServiceAccountToken ??
    true;
  if (name === 'default') saProblems.push(`${id(pod)}: usa la ServiceAccount default`);
  const mayMount =
    ns === 'monitoring' ? MONITORING_API_CLIENTS.test(name) : ALLOWED_BINDINGS.has(`${ns}/${name}`);
  if (mounts && !mayMount) saProblems.push(`${id(pod)}: monta el token de ${name} sin necesitarlo`);
}
check('una ServiceAccount por componente y token montado solo donde hace falta', saProblems);

const bound = [];
const subjectsIn = (binding, where) =>
  (binding.subjects ?? [])
    .filter(
      (s) =>
        s.kind === 'ServiceAccount' &&
        NAMESPACES.includes(s.namespace ?? binding.metadata.namespace),
    )
    .map((s) => ({
      sa: `${s.namespace ?? binding.metadata.namespace}/${s.name}`,
      role: `${binding.roleRef.kind}/${binding.roleRef.name}`,
      where,
    }));
for (const b of get('clusterrolebindings')) bound.push(...subjectsIn(b, 'clúster'));
for (const b of get('rolebindings', '-A')) bound.push(...subjectsIn(b, b.metadata.namespace));
// También los grupos: nadie debe dar permisos a "todas las ServiceAccounts" de un namespace nuestro.
const groupGrants = [...get('clusterrolebindings'), ...get('rolebindings', '-A')].filter((b) =>
  (b.subjects ?? []).some(
    (s) => s.kind === 'Group' && NAMESPACES.some((ns) => s.name === `system:serviceaccounts:${ns}`),
  ),
);
check(
  'RBAC: ninguna ServiceAccount con cluster-admin',
  bound.filter((b) => b.role === 'ClusterRole/cluster-admin').map((b) => `${b.sa} → ${b.role}`),
);
check(
  'RBAC: las ServiceAccounts de las aplicaciones no tienen permisos extra',
  bound
    .filter((b) => APP_NAMESPACES.includes(b.sa.split('/')[0]) && !ALLOWED_BINDINGS.has(b.sa))
    .map((b) => `${b.sa} → ${b.role} (${b.where})`)
    .concat(
      groupGrants.map((b) => `${b.metadata.name}: permisos para un grupo de ServiceAccounts`),
    ),
);
const summary = [...new Set(bound.map((b) => `${b.sa} → ${b.role}`))].sort();
console.log(`[k8s]       ServiceAccounts con permisos (${summary.length}): ${summary.join('; ')}`);

process.exit(failed ? 1 : 0);
