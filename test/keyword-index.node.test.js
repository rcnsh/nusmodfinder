// @ts-check
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { build } from '../scripts/build-keyword-index.mjs';
import { parseKeywordIndex } from '../src/keyword-index.js';

const read = (/** @type {string} */ rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)));
const bufferOf = (/** @type {string} */ rel) => new Uint8Array(read(rel)).buffer;

describe('the keyword index file', () => {
  it('test/fixtures/keyword-index.bin is what scripts/build-keyword-index.mjs builds from the fixture corpus', async () => {
    expect(Buffer.compare(read('test/fixtures/keyword-index.bin'), await build('fixture'))).toBe(0);
  });

  it('data/keyword-index.bin holds the production bundle\'s rows', () => {
    const { production } = JSON.parse(read('data/vectors.json').toString()).bundles;
    const { header } = parseKeywordIndex(bufferOf('data/keyword-index.bin'));
    expect(header).toMatchObject({ corpus: 'production', dataVersion: production.dataVersion, count: production.count });
  });

  it('refuses other bytes and a cut file', () => {
    const buffer = bufferOf('test/fixtures/keyword-index.bin');
    expect(() => parseKeywordIndex(new ArrayBuffer(64))).toThrow(/magic/);
    expect(() => parseKeywordIndex(buffer.slice(0, -1))).toThrow(/size/);
  });
});
