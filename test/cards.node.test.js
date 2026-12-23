// @ts-check
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { build } from '../scripts/build-cards.mjs';
import { parseCardsFile } from '../src/card-file.js';

const read = (/** @type {string} */ rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');

describe('the result cards file', () => {
  it('test/fixtures/cards.json is what scripts/build-cards.mjs builds from the fixture corpus', async () => {
    expect(read('test/fixtures/cards.json')).toBe(await build('fixture'));
  });

  it('data/cards.json holds the production bundle\'s rows', () => {
    const file = JSON.parse(read('data/cards.json'));
    const { production } = JSON.parse(read('data/vectors.json')).bundles;
    expect(file).toMatchObject({ corpus: 'production', dataVersion: production.dataVersion, count: production.count });
    expect(file.rows).toHaveLength(production.count);
  });

  it('refuses another schema and a short file', () => {
    const file = JSON.parse(read('test/fixtures/cards.json'));
    expect(() => parseCardsFile({ ...file, schema: 'vnm-cards/0' })).toThrow(/schema/);
    expect(() => parseCardsFile({ ...file, rows: file.rows.slice(1) })).toThrow(/count/);
  });
});
