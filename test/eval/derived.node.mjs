// @ts-check
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from '../../eval/lib/sets.mjs';

const readJson = (/** @type {string} */ path) => JSON.parse(readFileSync(join(REPO, path), 'utf8'));

/** @type {string} */
export const CORPUS_SHA = readJson('eval/groups.json').corpus.moduleInfoSha256;
export const GRADES = [2, 2, 1, 1, 1, 0, 0, 0, 0, 0];
export const ANSWERABLE = 12;
const TAGGED = 4;
const UNSCORED = 4;

export function derived() {
  const picked = readJson('eval/dev/queries.json').queries.slice(0, ANSWERABLE + TAGGED + UNSCORED);
  const kind = (/** @type {number} */ i) => (i < ANSWERABLE ? 'answerable' : i < ANSWERABLE + TAGGED ? 'tagged' : 'unscored');
  const queries = picked.map((/** @type {any} */ q, /** @type {number} */ i) => ({
    id: q.id, text: q.text, persona: q.persona, shapes: [kind(i) === 'tagged' ? 'noanswer' : 'topical'],
  }));
  /** @type {Record<string, string[]>} */
  const ranked = {};
  /** @type {Record<string, { judgments: Record<string, number> }>} */
  const judged = {};
  queries.forEach((/** @type {any} */ q, /** @type {number} */ i) => {
    const n = kind(i) === 'answerable' ? GRADES.length : 3;
    ranked[q.id] = Array.from({ length: n }, (_, r) => `ZZ${String(i).padStart(2, '0')}R${r}`);
    judged[q.id] = { judgments: Object.fromEntries(ranked[q.id].map((c, r) => [c, kind(i) === 'answerable' ? GRADES[r] : 0])) };
  });
  judged[queries[ANSWERABLE].id].judgments.ZZTAGGED = 2;
  /** @type {string[]} */
  const ids = queries.map((/** @type {any} */ q) => q.id);
  return {
    querySet: { schema: 'vnm-eval-queries/1', set: 'x', version: 'derived-v1', queries },
    qrels: { schema: 'vnm-eval-qrels/1', set: 'x', version: 'qrels-derived-v1', corpus: { moduleInfoSha256: CORPUS_SHA }, groups: [], queries: judged },
    ranked,
    answerable: ids.slice(0, ANSWERABLE),
    tagged: ids.slice(ANSWERABLE, ANSWERABLE + TAGGED),
    unscored: ids.slice(ANSWERABLE + TAGGED),
    primary: ids.slice(0, ANSWERABLE + 1),
  };
}
/** @typedef {ReturnType<typeof derived>} Derived */

/**
 * @param {any} querySet
 * @param {string} variant
 * @param {string} set
 * @param {any} ranker
 * @param {Record<string, string[]>} codes
 * @param {{ status?: Record<string, number>, config?: any }} [options]
 */
export function runFile(querySet, variant, set, ranker, codes, { status = {}, config = { mode: 'hybrid', filters: true } } = {}) {
  return {
    schema: 'vnm-eval-run/1', variant, set, ranker,
    corpus: { moduleInfoSha256: CORPUS_SHA },
    queries: { version: querySet.version, sha256: createHash('sha256').update(JSON.stringify(querySet.queries)).digest('hex'), count: querySet.queries.length },
    config,
    results: Object.fromEntries(Object.entries(codes).map(([id, c]) => [id, status[id] ? { status: status[id], codes: [] } : { status: 200, codes: c }])),
    docs: {},
  };
}

/** @param {Record<string, string[]>} codes */
export const copy = (codes) => Object.fromEntries(Object.entries(codes).map(([id, c]) => [id, [...c]]));
