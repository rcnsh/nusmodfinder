// @ts-check
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { ftsPhrases } from '../src/fts-query.js';
import { bm25Scores } from '../src/keyword-index.js';
import { keywordIndex, keywordIndexUsable, searchKeywords } from '../src/keywords.js';
import { ftsMatch, lexicalSearch } from '../src/lexical.js';
import { denseBundle } from '../src/dense.js';
import { Trace } from '../src/timing.js';

/** @typedef {import('../src/vector-bundle.js').Constraints} Constraints */
/** @typedef {{ q: string, terms?: import('../src/fts-query.js').FtsTerms }} KeywordQuery */

/** @type {Constraints[]} */
export const FILTERS = [
  { level: 3 }, { sem: 1 }, { credits: 4 }, { sem: 2, level: [1, 2], credits: [2, 4] }, { faculty: 'Computing' }, { sem: 3 }, { level: 8 },
  { ng: true, study: 'ug2' }, { ng: true, study: 'grad', sem: 1 }, { ng: true, study: 'ug3', sem: 2, credits: 4 },
  { exam: 0 }, { exam: 0, sem: 1 }, { su: 1 }, { hoursBelow: 8 }, { prereq: 'none' },
  { levelWindow: { min: 3, max: 4 } }, { levelWindow: { min: 5, max: null }, su: 1 },
  { ranges: [['CS', 'CS:'], ['GE', 'GF']] }, { ranges: [['CS2', 'CS3']], sem: 1 }, { ranges: [] }, { faculty: 'No Such Faculty' },
];

const SCORE_TOLERANCE = 1e-12;

/**
 * @param {KeywordQuery[]} queries
 * @param {number} filtersPerQuery
 */
export async function expectParity(queries, filtersPerQuery) {
  expect(keywordIndexUsable()).toBe(true);
  /** @type {string[]} */
  const orders = [];
  let searches = 0;
  let worst = 0;
  let tieSwaps = 0;
  const { codes } = denseBundle();
  const docOf = new Map(codes.map((c, i) => [c, i]));
  for (const [i, { q, terms }] of queries.entries()) {
    const match = ftsMatch(q, terms);
    const scores = bm25Scores(keywordIndex(), ftsPhrases(q, terms));
    const scoreOf = (/** @type {string} */ code) => scores[/** @type {number} */ (docOf.get(code))];
    const tied = (/** @type {string} */ a, /** @type {string} */ b) => Math.abs(scoreOf(a) - scoreOf(b)) <= SCORE_TOLERANCE * scoreOf(b);
    if (match) {
      const { results } = await env.DB.prepare('SELECT m.code AS code, rank FROM modules_fts CROSS JOIN modules m ON m.rowid = modules_fts.rowid WHERE modules_fts MATCH ?').bind(match).all();
      expect(scores.filter((s) => s > 0).length, q).toBe(results.length);
      for (const r of results) worst = Math.max(worst, Math.abs(scoreOf(String(r.code)) / Number(r.rank) + 1));
    }
    const filters = [{}, ...Array.from({ length: filtersPerQuery }, (_, k) => FILTERS[(i * filtersPerQuery + k) % FILTERS.length])];
    for (const filter of filters) {
      for (const limit of [50, 100]) {
        const fromD1 = await lexicalSearch(env.DB, q, filter, limit, new Trace(), terms);
        const fromIndex = searchKeywords(q, filter, limit, terms);
        searches++;
        if (fromIndex.join() === fromD1.join()) continue;
        tieSwaps++;
        if (fromIndex.length !== fromD1.length || !fromD1.every((c, k) => tied(c, fromIndex[k]))) orders.push(`${q} ${JSON.stringify(filter)} ${limit}: D1 ${fromD1.slice(0, 5)}, index ${fromIndex.slice(0, 5)}`);
      }
    }
  }
  console.log(`[keyword-parity] ${JSON.stringify({ queries: queries.length, searches, differing: orders.length, tieSwaps, worstRelativeScoreGap: worst })}`);
  expect(orders.slice(0, 10)).toEqual([]);
  expect(worst).toBeLessThan(SCORE_TOLERANCE);
}
