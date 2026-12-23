// @ts-check
import { beforeAll, describe, expect, it } from 'vitest';
import queryFixture from './fixtures/lexical-queries.json';
import { callJson, seed } from './helpers.js';
import { FILTERS, expectParity } from './keyword-parity.js';
import { ftsCalls, recordingDb } from './regressions/support.js';

/** @type {import('./fakes.js').Fakes} */
let fakes;
beforeAll(async () => { fakes = await seed({ facets: true }); });

describe('the keyword index in the Worker', () => {
  it('ranks as D1\'s FTS5 does, under every filter, prefix and correction', async () => {
    const plain = queryFixture.queries.slice(0, 60).map((q) => ({ q }));
    const typed = [
      { q: 'introduction programming', terms: { prefixes: ['introductoin'], corrections: [{ from: 'introductoin', to: 'introduction' }] } },
      { q: 'comput stat', terms: { prefixes: ['comput', 'stat'], corrections: [] } },
      { q: 'learning learning machine' }, { q: 'caf\u00e9 na\u00efve' }, { q: '\u0301' }, { q: '!!!' }, { q: 'd\u1eadta analysis' }, { q: 'H\u1ed3 Ch\u00ed Minh' }, { q: '\u1ed9' }, { q: 'the of and' },
    ];
    await expectParity([...plain, ...typed], 4);
    await expectParity([{ q: 'data analysis' }], FILTERS.length);
  });

  it('a search asks D1 for no keyword match while the versions agree', async () => {
    /** @type {import('./regressions/support.js').DbCall[]} */
    const log = [];
    const { status, body } = await callJson('/search?q=machine%20learning&level=3', { fakes, env: { DB: recordingDb(log) } });
    expect(status).toBe(200);
    expect(body.retrieval.lexical).toBeGreaterThan(0);
    expect(ftsCalls(log)).toEqual([]);
    expect(log.map((c) => c.sql)).toEqual([expect.stringContaining('FROM meta')]);
  });
});
