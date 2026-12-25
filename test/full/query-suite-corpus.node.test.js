// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { REPO } from '../../eval/lib/sets.mjs';
import { isCohortOnly } from '../../eval/query-rules/cohort-only.mjs';
import { build } from '../../scripts/build-vocabulary.mjs';
import { loadPinnedCorpus, MODULE_INFO_PATH } from '../../scripts/pinned-corpus.mjs';
import { queryTokens } from '../../src/fts-query.js';
import { correctQuery } from '../../src/typo.js';
import { parseVocabulary } from '../../src/vocabulary.js';

const available = process.env.FULL_CORPUS === '1' || existsSync(MODULE_INFO_PATH);
/** @param {string} p */
const readJson = (p) => JSON.parse(readFileSync(join(REPO, p), 'utf8'));

/** @type {any[]} */
const items = readJson('test/query-suite/queries.json').items;
const gibberish = readJson('eval/dev/gibberish.json').strings;
const collision = readJson('eval/query-rules/collision-list.json');
const pillars = readJson('eval/query-rules/ge-pillars.json').prefixes;
const groups = readJson('eval/groups.json').groups;

/**
 * @param {string[]} codes
 * @param {string} p
 */
const membersOf = (codes, p) => {
  const lo = /\d$/.test(p) ? p : `${p}0`;
  const hi = `${p}:`;
  return codes.filter((c) => c >= lo && c < hi);
};

describe.skipIf(!available)('the query suite against the pinned corpus', () => {
  /** @type {Awaited<ReturnType<typeof loadPinnedCorpus>>} */
  let corpus;
  /** @type {Map<string, any>} */
  let offered;
  /** @type {Map<string, any>} */
  let catalogue;
  /** @type {string[]} */
  let codes;
  /** @type {Set<string>} */
  let prefixes;
  /** @type {Map<string, number>} */
  let df;
  /** @type {Map<string, number>} */
  const groupOf = new Map();
  groups.forEach((/** @type {string[]} */ g, /** @type {number} */ i) => g.forEach((m) => groupOf.set(m, i)));
  /** @param {string[]} members */
  const groupCount = (members) => new Set(members.map((m) => (groupOf.has(m) ? `g${groupOf.get(m)}` : m))).size;

  beforeAll(async () => {
    corpus = await loadPinnedCorpus();
    offered = new Map(corpus.modules.map((m) => [m.code, m]));
    catalogue = new Map(corpus.records.map((r) => [String(r.moduleCode), r]));
    codes = [...offered.keys()].sort();
    prefixes = new Set(codes.map((c) => /** @type {RegExpExecArray} */ (/^[A-Z]+/.exec(c))[0]));
    df = new Map();
    for (const m of corpus.modules) for (const t of new Set(queryTokens(`${m.title} ${m.description}`))) df.set(t, (df.get(t) ?? 0) + 1);
  }, 120_000);

  it('G ≤ 50 for every partial-code and pillar item, and each item records its G', () => {
    const partial = items.filter((it) => it.row === 'partial-code');
    expect(partial).toHaveLength(6);
    /** @type {Record<string, number>} */
    const got = {};
    for (const it of partial) {
      const members = membersOf(codes, it.params.prefix);
      expect(members.length, it.id).toBeGreaterThan(0);
      const G = groupCount(members);
      got[it.text] = G;
      expect(G, it.id).toBe(it.params.G);
      expect(G, it.id).toBeLessThanOrEqual(50);
      expect(it.topK, it.id).toBe(50);
    }
    expect(got).toEqual({ CS32: 27, cs101: 1, 'cs 32': 27, GEA: 1, gess: 27, GEX: 14 });
  });

  it('the GE-inside-a-longer-query items count groups among all pillar members', () => {
    const members = codes.filter((c) => pillars.includes(/** @type {RegExpExecArray} */ (/^[A-Z]+/.exec(c))[0]));
    for (const it of items.filter((x) => x.row === 'ge-in-longer')) {
      expect(it.params.pillarGroups, it.id).toBe(groupCount(members));
      expect(it.params.minCount, it.id).toBe(Math.min(10, groupCount(members)));
    }
  });

  it('names offered codes where a rule pins or requires them, and catalogue-only or absent codes where it must not', () => {
    for (const it of items) {
      const p = it.params;
      for (const c of [...(it.interpreted.pin ?? []), ...(p.code && it.rule === 'code-at-rank-1' ? [p.code] : []), ...(p.codes ?? []), ...(p.answers ?? []), ...(p.mustInclude ?? [])]) {
        expect(offered.has(c), `${it.id} ${c} offered`).toBe(true);
      }
      if (p.reason === 'not-offered') {
        expect(offered.has(p.code), it.id).toBe(false);
        expect(catalogue.get(p.code)?.title, it.id).toBe(p.title);
        expect(prefixes.has(/** @type {RegExpExecArray} */ (/^[A-Z]+/.exec(p.code))[0]), it.id).toBe(true);
      }
      if (p.reason === 'unknown-code') {
        expect(catalogue.has(p.code), it.id).toBe(false);
        expect(prefixes.has(/** @type {RegExpExecArray} */ (/^[A-Z]+/.exec(p.code))[0]), it.id).toBe(true);
        expect(p.code, it.id).not.toMatch(/^[A-Z]+\d000$/);
      }
      if (it.rule === 'routes-nothing') expect(offered.has(p.code), it.id).toBe(false);
    }
  });

  it('the beginner items name level-1/2 answers; the mixed items have at least M prefix members; cs 3000 has level-3 CS members', () => {
    for (const it of items.filter((x) => x.rule === 'beginner')) {
      for (const c of it.params.answers) expect(offered.get(c).level, `${it.id} ${c}`).toBeLessThanOrEqual(2);
    }
    for (const it of items.filter((x) => x.rule === 'mixed-prefix')) {
      expect(membersOf(codes, it.params.prefix).length, it.id).toBeGreaterThanOrEqual(it.params.M);
    }
    const cs3 = codes.filter((c) => c.startsWith('CS') && /^CS\d/.test(c) && offered.get(c).level === 3);
    expect(cs3.length).toBeGreaterThan(0);
    expect(offered.has('CS3000')).toBe(false);
  });

  it('the no-background beginner answers have no prerequisite, so they hold under either prereq semantics', () => {
    const it = items.find((x) => x.text === 'economics with no background');
    for (const c of it.params.answers) expect(offered.get(c).prerequisite, c).toBeNull();
  });

  it('gibberish texts (the set and the suite\'s) give no signal the no-signal check reads: every token df 0, no ≥ 4-letter prefix match, no prefix or code shape', () => {
    const texts = [...gibberish.map((/** @type {any} */ g) => g.text), ...items.filter((x) => x.row === 'gibberish').map((x) => x.text)];
    const vocab = [...df.keys()];
    /** @type {string[]} */
    const problems = [];
    for (const t of texts) {
      for (const tok of queryTokens(t)) {
        if ((df.get(tok) ?? 0) > 0) problems.push(`${t}: ${tok} has df > 0`);
        if (/^[a-z]{4,}$/.test(tok) && vocab.some((v) => v.startsWith(tok))) problems.push(`${t}: ${tok} is a prefix of a corpus token`);
        if (prefixes.has(tok.toUpperCase())) problems.push(`${t}: ${tok} is a module prefix`);
        const letters = /^([a-z]+)\d/.exec(tok)?.[1];
        if (letters && prefixes.has(letters.toUpperCase())) problems.push(`${t}: ${tok} is code-shaped`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the corrector turns each typo item into its clean form, but for sc4-027, whose stem is a prefix match', async () => {
    const vocab = parseVocabulary(JSON.parse(await build('pinned')));
    for (const it of items.filter((x) => x.row === 'typo')) {
      expect(correctQuery(it.text, vocab).text, it.id).toBe(it.id === 'sc4-027' ? it.text : it.params.clean);
    }
  });

  it('the guard count rule binds: two guards carry an off-list prefix token with ≥ M members, a prefix the suite also joins or routes', () => {
    /** @type {Record<string, string[]>} */
    const binding = {};
    for (const it of items.filter((x) => x.rule === 'guard' && x.params.collisionTokens.length === 0)) {
      const toks = it.params.letterTokens.filter((/** @type {string} */ t) => prefixes.has(t.toUpperCase()));
      if (toks.length) binding[it.id] = toks;
    }
    expect(binding).toEqual({ 'sc4-085': ['cs'], 'sc4-087': ['lsm'] });
    const M = readJson('test/query-suite/queries.json').thresholds.M;
    for (const t of Object.values(binding).flat()) {
      const P = t.toUpperCase();
      expect(collision.list, t).not.toContain(P);
      expect(membersOf(codes, P).length, t).toBeGreaterThanOrEqual(M);
      expect(items.some((x) => (x.interpreted.pin ?? []).some((/** @type {string} */ c) => c.startsWith(P) && /^\d/.test(c.slice(P.length))) || x.interpreted.prefix === P), t).toBe(true);
    }
  });

  it('every collision-list entry and pillar prefix is an offered-module prefix; the listed non-prefixes are not', () => {
    for (const p of [...collision.list, ...pillars]) expect(prefixes.has(p), p).toBe(true);
    for (const p of collision.notPrefixes) expect(prefixes.has(p), p).toBe(false);
  });

  it('the collision review covers every offered prefix that is on neither the list nor the pillar list, once', () => {
    const r = readJson('eval/query-rules/collision-review.json');
    const reviewed = [...r.added, ...Object.keys(r.keptOff), ...Object.keys(r.dictionaryHitKeptOff)].sort();
    const before = collision.list.filter((/** @type {string} */ p) => !r.added.includes(p));
    expect(reviewed).toEqual([...prefixes].filter((p) => !before.includes(p) && !pillars.includes(p)).sort());
    expect(prefixes.size).toBe(304);
  });

  it('the cohort-only rule: d-011\'s modules, and 65 offered modules in all', () => {
    for (const c of ['ACC1701XA', 'ACC1701XC']) expect(isCohortOnly(offered.get(c).prerequisite), c).toBe(true);
    for (const c of ['ACC2706', 'FIN2704X', 'QF1100']) expect(isCohortOnly(offered.get(c).prerequisite), c).toBe(false);
    expect(corpus.modules.filter((m) => isCohortOnly(m.prerequisite)).length).toBe(65);
  });
});
