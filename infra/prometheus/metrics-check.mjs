// make metrics-check: consulta /api/v1/targets de Prometheus y falla si algún target no está `up`.
// Espera hasta METRICS_CHECK_TIMEOUT_S (90 s por defecto) a que cada target haga su primer scrape.
const base =
  process.env.PROMETHEUS_URL ?? `http://127.0.0.1:${process.env.PROMETHEUS_PORT ?? 9090}`;
const deadline = Date.now() + Number(process.env.METRICS_CHECK_TIMEOUT_S ?? 90) * 1000;

async function targets() {
  const res = await fetch(`${base}/api/v1/targets?state=active`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Prometheus respondió ${res.status}`);
  return (await res.json()).data.activeTargets;
}

let last = [];
for (;;) {
  try {
    last = await targets();
    if (last.length > 0 && last.every((t) => t.health === 'up')) break;
  } catch (err) {
    last = [{ scrapePool: 'prometheus', scrapeUrl: base, health: 'down', lastError: String(err) }];
  }
  if (Date.now() > deadline) break;
  await new Promise((r) => setTimeout(r, 3000));
}

const rows = last
  .map((t) => ({ job: t.scrapePool, url: t.scrapeUrl, health: t.health, error: t.lastError }))
  .sort((a, b) => a.job.localeCompare(b.job));
for (const r of rows)
  console.log(
    `${r.health === 'up' ? 'up  ' : 'DOWN'}  ${r.job.padEnd(22)} ${r.url}${r.error ? `  (${r.error})` : ''}`,
  );
const down = rows.filter((r) => r.health !== 'up');
if (down.length > 0) {
  console.error(`metrics-check: ${down.length} de ${rows.length} targets no están up`);
  process.exit(1);
}
console.log(`metrics-check: ${rows.length} targets up`);
