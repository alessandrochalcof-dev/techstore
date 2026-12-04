import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EventSchemas,
  RoutingKeys,
  SampleEvents,
  invalidSamples,
  parseEvent,
} from '../src/index.js';

const root = join(__dirname, '..');

describe('contrato publicado (schemas/ y fixtures/)', () => {
  it('los archivos exportados están al día con los esquemas zod', async () => {
    // @ts-expect-error módulo JS sin tipos
    const { contractFiles } = await import('../scripts/export-contracts.mjs');
    for (const [path, content] of Object.entries(
      (await contractFiles()) as Record<string, string>,
    )) {
      expect(readFileSync(join(root, path), 'utf8'), `${path}: ejecuta pnpm export`).toBe(content);
    }
  });

  for (const key of Object.values(RoutingKeys)) {
    it(`${key}: el ejemplo válido cumple el esquema y las variantes rotas no`, () => {
      expect(parseEvent(key, SampleEvents[key])).toEqual(SampleEvents[key]);
      for (const { name, event } of invalidSamples(key))
        expect(() => parseEvent(key, event), name).toThrow();
    });
  }

  it('cada routing key tiene esquema v1', () => {
    expect(Object.keys(EventSchemas).sort()).toEqual(Object.values(RoutingKeys).sort());
  });
});
