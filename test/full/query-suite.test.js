// @ts-check
import { describe, expect, inject, it, beforeAll } from 'vitest';
import catalogueFile from 'catalogue-only-data';
import groupsFile from '../../eval/groups.json';
import gibberishFile from '../../eval/dev/gibberish.json';
import suiteFile from '../query-suite/queries.json';
import { INTENT, PARSE_PHRASES } from '../../src/intents.js';
import { createFakes } from '../fakes.js';
import { callJson, codes, seed, seedCatalogue, shown } from '../helpers.js';
import { CacheAI } from '../oracle/shared.js';

const corpus = inject('corpus');
const bundleKind = inject('vectorsBundle');

const IN_FORCE = new Set(['codes', 'typos', 'groups', 'no-signal', ...(PARSE_PHRASES ? ['constraint-phrases'] : [])]);
const SELECTED_PREREQ = INTENT.prereq;
const NEVER_SKIPPED = new Set(['typo', 'gibberish', 'nonexistent-code', 'guard']);

/** @typedef {{ id: string, row: string, text: string, topK: number, rule: string, params: any, interpreted: any, origin: string }} Item */
const suite = /** @type {{ items: Item[], thresholds: { T: number, M: number } }} */ (/** @type {unknown} */ (suiteFile));

/** @param {Item} item */
function waitingFor(item) {
  const i = item.interpreted;
  /** @type {Set<string>} */
  const needs = new Set(['codes']);
  if (item.row === 'typo') needs.add('typos');
  if (item.row === 'gibberish') needs.add('no-signal');
  if (i.level !== null && item.rule !== 'prefix-level-mask') needs.add('level-phrases');
  if (i.exam !== null || i.su !== null || i.hoursBelow !== null || i.prereq !== null) needs.add('constraint-phrases');
  return [...needs].filter((w) => !IN_FORCE.has(w)).sort();
}

const letters = (/** @type {string} */ c) => /** @type {RegExpExecArray} */ (/^[A-Z]+/.exec(c))[0];
/** @param {string} p @returns {[string, string]} */
const range = (p) => [/\d$/.test(p) ? p : `${p}0`, `${p}:`];
/** @param {string} code @param {string} p */
const inRange = (code, p) => { const [lo, hi] = range(p); return code >= lo && code < hi; };
/** @type {Map<string, number>} */
const groupOf = new Map();
groupsFile.groups.forEach((g, i) => g.forEach((m) => groupOf.set(m, i)));
const gkey = (/** @type {string} */ c) => (groupOf.has(c) ? `g${groupOf.get(c)}` : c);
/** @param {string[]} list */
const projectGroups = (list) => { const seen = new Set(); return list.filter((c) => (seen.has(gkey(c)) ? false : (seen.add(gkey(c)), true))); };

const RUN = suite.items.filter((it) => waitingFor(it).length === 0);
const NOT_RUN = suite.items.filter((it) => waitingFor(it).length > 0);

describe.skipIf(!corpus || bundleKind !== 'pinned')('the query suite over the pinned corpus and bundle', () => {
  const c = /** @type {FullCorpus} */ (corpus);
  const offered = c.modules.map((m) => m.code).sort();
  const moduleOf = new Map(c.modules.map((m) => [m.code, m]));
  /** @param {string} p */
  const members = (p) => offered.filter((code) => inRange(code, p));
  /**
   * @param {string} code
   * @param {Record<string, string>} param
   */
  const satisfies = (code, param) => {
    const m = /** @type {NormalisedModule} */ (moduleOf.get(code));
    return Object.entries(param).every(([k, v]) => {
      if (k === 'exam') return m.examSemesters.length === 0;
      if (k === 'su') return m.su || m.gradingBasis === 'Completed Satisfactory/Unsatisfactory';
      if (k === 'hoursBelow') return m.workloadHours !== null && m.workloadHours < Number(v);
      if (k === 'prereq') return m.prereqNone || m.prereqCohortOnly;
      throw new Error(`unknown constraint param ${k}`);
    });
  };
  const fakes = createFakes();
  const ai = new CacheAI();
  fakes.ai = /** @type {any} */ (ai);

  beforeAll(async () => {
    await seed({ modules: c.modules });
    await seedCatalogue(createFakes(), catalogueFile.rows, c.acadYear);
  }, 600_000);

  /** @param {string} text @param {number} topK @param {string} [extra] */
  const search = async (text, topK, extra = '') => {
    ai.missing.length = 0;
    const res = await callJson(`/search?q=${encodeURIComponent(text)}&topK=${topK}${extra}`, { fakes });
    expect(res.status, text).toBe(200);
    return { body: res.body, missing: [...ai.missing] };
  };

  for (const item of RUN) {
    it(`${item.id} [${item.row}] ${JSON.stringify(item.text)}`, async () => {
      const { body, missing } = await search(item.text, item.topK);
      const p = item.params;
      const want = JSON.parse(JSON.stringify(item.interpreted).replace('"$selected"', JSON.stringify(SELECTED_PREREQ)));
      expect(body.interpreted, 'interpreted').toEqual(want);
      if (!(item.rule === 'no-match' && p.reason === 'not-offered')) {
        expect(missing, 'texts with no committed embedding').toEqual([]);
        expect(body.degraded, 'degraded').toBeUndefined();
      }
      const got = codes(body);
      const top10 = got.slice(0, 10);
      switch (item.rule) {
        case 'code-at-rank-1':
          expect(got[0]).toBe(p.code);
          for (const code of p.allSatisfy ? shown(body) : []) expect(satisfies(code, p.allSatisfy), code).toBe(true);
          break;
        case 'constraint': {
          expect(body.count).toBeGreaterThan(0);
          for (const code of shown(body)) expect(satisfies(code, p.param), code).toBe(true);
          const qs = new URLSearchParams(p.param).toString();
          const ref = await search(p.reference, item.topK, `&${qs}`);
          expect(ref.missing, 'reference texts with no committed embedding').toEqual([]);
          const refTop = new Set(codes(ref.body).slice(0, 10));
          const overlap = top10.filter((code) => refTop.has(code)).length;
          console.info(`[query suite] ${item.id} constraint overlap@10 with ${JSON.stringify(p.reference)}&${qs}: ${overlap} (min ${p.minOverlap})`);
          expect(overlap).toBeGreaterThanOrEqual(p.minOverlap);
          break;
        }
        case 'codes-at-ranks':
          expect(got.slice(0, p.codes.length)).toEqual(p.codes);
          break;
        case 'prefix-level-mask':
          expect(body.count).toBeGreaterThan(0);
          for (const code of got) {
            expect(inRange(code, p.prefix), code).toBe(true);
            expect(moduleOf.get(code)?.level, code).toBe(p.level);
          }
          break;
        case 'partial-mask': {
          const m = members(p.prefix);
          for (const code of got) expect(inRange(code, p.prefix), code).toBe(true);
          const listed = new Set(shown(body));
          for (const code of m) expect(listed.has(code), `member ${code}`).toBe(true);
          const G = new Set(m.map(gkey)).size;
          expect(G).toBe(p.G);
          expect(body.count).toBe(p.G);
          break;
        }
        case 'mixed-prefix':
          expect(top10.filter((code) => inRange(code, p.prefix)).length, top10.join(' ')).toBeGreaterThanOrEqual(p.M);
          break;
        case 'routes-nothing':
          expect(body.count).toBeGreaterThan(0);
          expect([body.interpreted.pin, body.interpreted.prefix]).toEqual([null, null]);
          expect(body.noMatch).toBeUndefined();
          expect(got).not.toContain(p.code);
          break;
        case 'ge-mask':
          expect(body.count).toBeGreaterThanOrEqual(p.minCount);
          for (const code of got) expect(p.prefixes, code).toContain(letters(code));
          break;
        case 'no-match':
          expect(body.count).toBe(0);
          expect(body.results).toEqual([]);
          expect(body.noMatch?.reason).toBe(p.reason);
          if (p.code) expect(body.noMatch.code).toBe(p.code);
          if (p.reason === 'not-offered') {
            expect(body.noMatch.title).toBe(p.title);
            expect(Array.isArray(body.noMatch.related)).toBe(true);
          }
          break;
        case 'guard': {
          expect(body.count).toBeGreaterThan(0);
          expect(body.interpreted.prefix).toBeNull();
          if (p.collisionTokens.length === 0) {
            const toks = new Set(p.letterTokens.map((/** @type {string} */ t) => t.toUpperCase()));
            expect(top10.filter((code) => toks.has(letters(code))).length, top10.join(' ')).toBeLessThanOrEqual(2);
          }
          for (const code of p.mustInclude ?? []) expect(top10, code).toContain(code);
          break;
        }
        case 'top10-level-window':
          for (const code of top10) {
            const level = /** @type {number} */ (moduleOf.get(code)?.level);
            expect(level >= p.min && (level <= p.max), code).toBe(true);
          }
          break;
        case 'beginner':
          for (const code of top10) expect(/** @type {number} */ (moduleOf.get(code)?.level), code).toBeLessThan(5);
          expect(got.slice(0, p.topN).some((code) => p.answers.includes(code)), got.slice(0, p.topN).join(' ')).toBe(true);
          break;
        case 'typo-overlap': {
          const clean = await search(p.clean, item.topK);
          const cleanTop = new Set(codes(clean.body).slice(0, 10));
          const overlap = top10.filter((code) => cleanTop.has(code)).length;
          console.info(`[query suite] ${item.id} typo overlap@10 with its clean form: ${overlap} (T = ${p.T})`);
          expect(overlap).toBeGreaterThanOrEqual(p.T);
          break;
        }
        default:
          throw new Error(`rule ${item.rule} needs a feature that is not in force`);
      }
    });
  }

  it('[codes] a bare prefix never takes in a longer one: cs returns no CSA code, ges no GESS code (hybrid and lexical)', async () => {
    expect(offered.some((code) => code.startsWith('CSA'))).toBe(true);
    expect(offered.some((code) => code.startsWith('GESS'))).toBe(true);
    for (const mode of ['hybrid', 'lexical']) {
      const cs = await search('cs', 50, `&mode=${mode}`);
      expect(cs.body.count, mode).toBe(50);
      expect(codes(cs.body).some((code) => code.startsWith('CSA')), mode).toBe(false);
      expect(codes(cs.body).every((code) => /^CS\d/.test(code)), mode).toBe(true);
      const ges = await search('ges', 50, `&mode=${mode}`);
      expect(codes(ges.body).some((code) => code.startsWith('GESS')), mode).toBe(false);
      expect(new Set(codes(ges.body).map(gkey)), mode).toEqual(new Set(members('GES').map(gkey)));
    }
    expect(codes((await search('cs', 50, '&mode=lexical')).body)).toEqual(projectGroups(members('CS')).slice(0, 50));
  });

  it('[constraint params] each constraint item\'s reference with its explicit param: every shown module satisfies it', async () => {
    const items = suite.items.filter((item) => item.rule === 'constraint');
    expect(items.length).toBe(12);
    for (const item of items) {
      const qs = new URLSearchParams(item.params.param).toString();
      const { body, missing } = await search(item.params.reference, item.topK, `&${qs}`);
      expect(missing, item.id).toEqual([]);
      expect(body.count, item.id).toBeGreaterThan(0);
      expect(body.filters, item.id).toEqual(Object.fromEntries(Object.entries(item.params.param).map(([k, v]) => [k, k === 'prereq' ? v : Number(v)])));
      for (const code of shown(body)) expect(satisfies(code, item.params.param), `${item.id} ${code}`).toBe(true);
    }
  });

  it('[no-signal] the gibberish gate half: at least 90% answer count 0 with noMatch no-signal', async () => {
    const strings = new Map(gibberishFile.strings.map((g) => [g.id, g.text]));
    /** @param {string[]} ids */
    const outcome = async (ids) => {
      const out = [];
      for (const id of ids) {
        const { body, missing } = await search(/** @type {string} */ (strings.get(id)), 20);
        expect(missing, id).toEqual([]);
        expect(body.degraded, id).toBeUndefined();
        if (body.count === 0) expect(body.noMatch, id).toEqual({ reason: 'no-signal' });
        out.push({ id, count: body.count });
      }
      return out;
    };
    const gate = await outcome(gibberishFile.split.gate);
    const empty = (/** @type {{ count: number }[]} */ xs) => xs.filter((x) => x.count === 0).length;
    console.log(`[no-signal] gate half ${empty(gate)}/${gate.length} count 0 (not: ${gate.filter((x) => x.count).map((x) => x.id).join(' ')})`);
    expect(empty(gate) / gate.length).toBeGreaterThanOrEqual(0.9);
  });

  it('lists the items it does not run yet, each with the feature it waits for', () => {
    const lines = NOT_RUN.map((item) => {
      const kind = NEVER_SKIPPED.has(item.row) ? 'pending' : 'skipped';
      return `${kind} ${item.id} [${item.row}] ${JSON.stringify(item.text)}: waits for ${waitingFor(item).join(', ')}`;
    });
    console.log(`[query suite] ${RUN.length} run, ${NOT_RUN.length} not run\n${lines.join('\n')}`);
    expect(RUN.length + NOT_RUN.length).toBe(90);
    for (const item of suite.items.filter((x) => x.row === 'nonexistent-code' || x.row === 'not-offered-code')) expect(RUN, item.id).toContain(item);
  });
});
