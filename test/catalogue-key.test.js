// @ts-check
import { expect, it } from 'vitest';
import { runPreDeployVerify } from '../scripts/verify-core.mjs';
import { catalogueKey } from '../src/rowhash.js';
import { fixture, seed, seedCatalogue } from './helpers.js';
import { adminApi, bundleFor, dataFiles, fixtureEntry, knownReason } from './ingest-support.js';

const CODES = ['ZZ1000', 'ZZ1001', 'ZZ1002'];

it('verify --pre-deploy refuses D1\'s catalogue when it is not the bundled file\'s, and passes it when it is', async () => {
  const fakes = await seed();
  await seedCatalogue(fakes, CODES.map((code) => [code, `Old ${code}`, null]));
  const bundle = await bundleFor(fixture.modules);
  const args = { api: adminApi(() => fakes), bundle, manifest: fixtureEntry, committedDataVersion: fixtureEntry.dataVersion, knownReason, dataFiles };
  const good = await runPreDeployVerify({ ...args, catalogue: { codes: CODES } });
  expect(good.ok).toBe(true);
  expect(good.catalogueKey).toEqual({ d1: await catalogueKey(CODES), file: await catalogueKey(CODES) });
  const bad = await runPreDeployVerify({ ...args, catalogue: { codes: [...CODES, 'ZZ1003'] } });
  expect(bad.ok).toBe(false);
  expect(bad.catalogueKey.d1).not.toBe(bad.catalogueKey.file);
});
