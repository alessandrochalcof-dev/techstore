// Exporta los contratos (zod) a JSON Schema y fixtures, para consumers en otros lenguajes (Go).
// Uso: pnpm --filter @techstore/contracts export  (requiere build). La prueba de contrato falla
// si los archivos versionados no coinciden con lo que genera este script.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { EventSchemas, SampleEvents, invalidSamples } from '../dist/index.js';

/** Archivos generados, ya formateados con Prettier (igual que el resto del repo). */
export async function contractFiles() {
  const files = {};
  for (const [key, versions] of Object.entries(EventSchemas)) {
    for (const [v, schema] of Object.entries(versions)) {
      files[`schemas/${key}.v${v}.json`] = zodToJsonSchema(schema, {
        name: `${key}.v${v}`,
        $refStrategy: 'none',
      });
    }
    files[`fixtures/valid/${key}.v1.json`] = SampleEvents[key];
    files[`fixtures/invalid/${key}.v1.json`] = invalidSamples(key);
  }
  const options = { ...(await resolveConfig(import.meta.url)), parser: 'json' };
  const out = {};
  for (const [p, c] of Object.entries(files)) out[p] = await format(JSON.stringify(c), options);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  for (const [p, c] of Object.entries(await contractFiles())) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  console.log('contratos exportados a schemas/ y fixtures/');
}
