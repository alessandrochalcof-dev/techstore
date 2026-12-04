import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RoutingKey } from './events/index.js';

/** Lee los fixtures publicados (fixtures/valid|invalid) para las pruebas de contrato de los consumers. */
const dir = join(__dirname, '..', 'fixtures');
export const contractFixtures = {
  valid: (key: RoutingKey): unknown =>
    JSON.parse(readFileSync(join(dir, 'valid', `${key}.v1.json`), 'utf8')),
  invalid: (key: RoutingKey): Array<{ name: string; event: unknown }> =>
    JSON.parse(readFileSync(join(dir, 'invalid', `${key}.v1.json`), 'utf8')),
};
