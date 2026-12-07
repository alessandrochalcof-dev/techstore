// Resume los informes JSON de Trivy: por imagen, vulnerabilidades HIGH y CRITICAL (y cuántas
// tienen arreglo publicado). Escribe resumen.md y decide el código de salida.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const [dir, failOn = 'critical'] = process.argv.slice(2);
const rows = [];
const details = [];
for (const file of readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()) {
  const report = JSON.parse(readFileSync(`${dir}/${file}`, 'utf8'));
  const vulns = (report.Results ?? []).flatMap((r) =>
    (r.Vulnerabilities ?? []).map((v) => ({ ...v, target: r.Type })),
  );
  const count = (severity, fixable) =>
    vulns.filter((v) => v.Severity === severity && (!fixable || v.FixedVersion)).length;
  const image = report.ArtifactName;
  rows.push({
    image,
    own: image.startsWith('techstore/'),
    os: report.Metadata?.OS
      ? `${report.Metadata.OS.Family} ${report.Metadata.OS.Name}`
      : 'sin SO (distroless/scratch)',
    critical: count('CRITICAL'),
    criticalFix: count('CRITICAL', true),
    high: count('HIGH'),
    highFix: count('HIGH', true),
  });
  const byPackage = new Map();
  for (const v of vulns) {
    const key = `${v.PkgName} ${v.InstalledVersion}`;
    const entry = byPackage.get(key) ?? {
      ids: new Set(),
      fix: v.FixedVersion ?? '',
      severity: v.Severity,
      type: v.target,
    };
    entry.ids.add(v.VulnerabilityID);
    if (v.Severity === 'CRITICAL') entry.severity = 'CRITICAL';
    byPackage.set(key, entry);
  }
  if (byPackage.size)
    details.push(
      `### ${image}\n\n| Paquete | Tipo | Severidad máx. | CVE | Arreglo |\n| --- | --- | --- | --- | --- |\n` +
        [...byPackage]
          .map(
            ([pkg, e]) =>
              `| ${pkg} | ${e.type} | ${e.severity} | ${[...e.ids].slice(0, 4).join(', ')}${e.ids.size > 4 ? ` (+${e.ids.size - 4})` : ''} | ${e.fix || 'sin arreglo'} |`,
          )
          .join('\n'),
    );
}

const table = (list) =>
  '| Imagen | Base | CRITICAL (con arreglo) | HIGH (con arreglo) |\n| --- | --- | --- | --- |\n' +
  list
    .map(
      (r) =>
        `| ${r.image} | ${r.os} | ${r.critical} (${r.criticalFix}) | ${r.high} (${r.highFix}) |`,
    )
    .join('\n');
const own = rows.filter((r) => r.own);
const third = rows.filter((r) => !r.own);
const md = `# Escaneo de imágenes con Trivy\n\nSeveridades HIGH y CRITICAL. Entre paréntesis, las que ya tienen versión corregida.\n\n## Imágenes propias\n\n${table(own)}\n\n## Imágenes de terceros\n\n${table(third)}\n\n## Detalle por imagen\n\n${details.join('\n\n')}\n`;
writeFileSync(`${dir}/resumen.md`, md);

for (const r of rows)
  console.log(
    `[k8s] ${r.own ? 'propia ' : 'tercero'} ${r.image}: CRITICAL ${r.critical} (${r.criticalFix} con arreglo), HIGH ${r.high} (${r.highFix} con arreglo)`,
  );
const blocking = own.filter((r) => r.criticalFix > 0);
if (failOn !== 'none' && blocking.length) {
  console.log(
    `[k8s] FALLO imágenes propias con CRITICAL corregible: ${blocking.map((r) => r.image).join(', ')}`,
  );
  process.exit(1);
}
