// @ts-check
import { describe, expect, it } from 'vitest';
import { readBundledCatalogue } from '../scripts/catalogue-check.mjs';
import { catalogueKey } from '../src/rowhash.js';

describe('catalogueKey', () => {
  it('is 12 hex characters over the codes, whatever their order, and moves when a code is added or dropped', async () => {
    const k = await catalogueKey(['CS1010', 'AA0999', 'GEQ1000']);
    expect(k).toMatch(/^[0-9a-f]{12}$/);
    expect(await catalogueKey(['GEQ1000', 'CS1010', 'AA0999'])).toBe(k);
    expect(await catalogueKey(['CS1010', 'AA0999'])).not.toBe(k);
    expect(await catalogueKey(['CS1010', 'AA0999', 'GEQ1000', 'ZZ1000'])).not.toBe(k);
    expect(await catalogueKey([])).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe('the bundled catalogue file', () => {
  it('is the one the Worker ships (wrangler.jsonc aliases catalogue-codes-data to it)', async () => {
    const file = await readBundledCatalogue();
    expect(file.codes.length).toBeGreaterThan(10_000);
    expect(file.path).toMatch(/data\/catalogue-codes\.json$/);
  });
});
