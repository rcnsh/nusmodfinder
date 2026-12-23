// @ts-check
import { beforeAll, describe, expect, inject, it } from 'vitest';
import devQueries from '../../eval/dev/queries.json';
import { intentContext } from '../../src/intent-data.js';
import { canonicalQuery, parseQuery } from '../../src/query-intent.js';
import queryFixture from '../fixtures/lexical-queries.json';
import { seed } from '../helpers.js';
import { expectParity } from '../keyword-parity.js';

const corpus = inject('corpus');

describe.skipIf(!corpus)('the keyword index over the full pinned corpus', () => {
  beforeAll(async () => { await seed({ modules: /** @type {FullCorpus} */ (corpus).modules }); }, 600_000);

  it('ranks as D1\'s FTS5 does for the fixture and dev queries', async () => {
    const dev = devQueries.queries.map(({ text }) => {
      const parsed = parseQuery(canonicalQuery(text.trim()), intentContext(() => false), []);
      return { q: parsed.lexical ?? '', terms: parsed.fts };
    });
    const broad = ['and', 'the', 'students will learn', 'how to', 'course'].map((q) => ({ q }));
    expect(dev.length).toBeGreaterThan(50);
    await expectParity([...dev, ...queryFixture.queries.map((q) => ({ q })), ...broad], 3);
  }, 1_200_000);
});
