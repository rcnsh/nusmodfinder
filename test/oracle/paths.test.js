// @ts-check
import { env } from 'cloudflare:workers';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import catalogueFile from 'catalogue-only-data';
import { denseBundle } from '../../src/dense.js';
import { groups } from '../../src/group-data.js';
import { filterSql } from '../../src/lexical.js';
import { RESULT_COLUMNS } from '../../src/modules.js';
import { vectorizeMetadata } from '../../src/rowhash.js';
import { localMatchesFilters } from '../../src/search.js';
import { compileMask } from '../../src/vector-bundle.js';
import { createFakes } from '../fakes.js';
import { call, callJson, seed, seedCatalogue, shown } from '../helpers.js';
import { classlessModules, shortlistAgainstOracle } from '../shortlist-oracle.js';
import * as live from './oracle.mjs';
import { COMBOS, QUERIES } from './shared.js';

const corpus = inject('corpus');
const { levelNoteOf, oracle, oracleShown, yearNoteOf } = corpus ? await live.oracleFor(corpus.acadYear) : live;

describe.skipIf(!corpus)('every exchange-mode path agrees with the oracle', () => {
  const c = /** @type {FullCorpus} */ (corpus);
  const moduleOf = new Map(c.modules.map((m) => [m.code, m]));
  /** @param {string} code @param {(typeof COMBOS)[number]} k */
  const shownByOracle = (code, k) => oracle(/** @type {NormalisedModule} */ (moduleOf.get(code)), { sem: k.sem, study: k.study }) !== 'closed';
  /** @param {(typeof COMBOS)[number]} k */
  const oracleSet = (k) => c.modules.filter((m) => shownByOracle(m.code, k)).map((m) => m.code).sort();
  /** @param {any} e */
  const hasYear = (e) => (e?.reasons ?? []).some((/** @type {any} */ r) => r.id === 'prereq:year-of-study');
  /** @param {any} e */
  const groCount = (e) => (e?.reasons ?? []).filter((/** @type {any} */ r) => r.id === 'gro:level-4000').length;
  /**
   * @param {NormalisedModule} m
   * @param {any} e
   * @param {1 | 2 | 'any'} sem
   * @param {import('../../src/ng-bit.js').Study} study
   */
  const entryWrong = (m, e, sem, study) => {
    const want = oracleShown(m, { sem, study });
    const year = want !== 'closed' && yearNoteOf(m, study) !== null;
    const gro = want !== 'closed' && levelNoteOf(m, study) !== null ? 1 : 0;
    return e?.status === want && hasYear(e) === year && groCount(e) === gro ? ''
      : `${m.code} ${study} sem ${sem}: ${e?.status}${hasYear(e) ? ' +year' : ''}${groCount(e) ? ` +gro×${groCount(e)}` : ''}, oracle ${want}${year ? ' +year' : ''}${gro ? ' +gro' : ''}`;
  };
  const fakes = createFakes();

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await seed({ modules: c.modules, fakes });
    const b = denseBundle();
    fakes.vectorize.vectors = new Map(b.codes.map((code, i) => [code, {
      id: code, values: Array.from(b.vectors.subarray(i * b.dims, (i + 1) * b.dims)),
      metadata: vectorizeMetadata(/** @type {NormalisedModule} */ (moduleOf.get(code))),
    }]));
    await seedCatalogue(createFakes(), catalogueFile.rows.slice(0, 200), c.acadYear);
  }, 600_000);
  afterAll(() => { vi.restoreAllMocks(); });

  it('set equality: the lexical filter SQL, the bundle mask and the D1 recheck each equal the oracle\'s open ∪ note', async () => {
    const b = denseBundle();
    const { results: rows } = /** @type {D1Result<import('../../src/modules.js').ResultRow>} */ (
      await env.DB.prepare(`SELECT ${RESULT_COLUMNS} FROM modules`).all());
    expect(rows.length).toBe(c.modules.length);
    for (const k of COMBOS) {
      const want = oracleSet(k);
      expect(want.length, k.qs).toBeGreaterThan(500);
      const { clauses, binds } = filterSql(k.echo);
      const { results } = /** @type {D1Result<{ code: string }>} */ (
        await env.DB.prepare(`SELECT m.code FROM modules m WHERE ${clauses.join(' AND ')} ORDER BY m.code`).bind(...binds).all());
      expect(results.map((r) => r.code), `lexical ${k.qs}`).toEqual(want);
      const mask = /** @type {(i: number) => boolean} */ (compileMask(b, k.echo));
      expect(b.codes.filter((_, i) => mask(i)).sort(), `bundle ${k.qs}`).toEqual(want);
      expect(rows.filter((r) => localMatchesFilters(r, k.echo)).map((r) => r.code).sort(), `recheck ${k.qs}`).toEqual(want);
    }
  }, 300_000);

  it('the standby and the bundle leak nothing', async () => {
    for (const k of COMBOS) {
      for (const q of QUERIES) {
        const path = `/search?q=${encodeURIComponent(q)}&${k.qs}&mode=vector&topK=50`;
        const bundle = await callJson(path, { fakes, env: { COLLAPSE_GROUPS: 'off' } });
        const standby = await callJson(path, { fakes, env: { DENSE_BACKEND: 'vectorize', COLLAPSE_GROUPS: 'off' } });
        for (const code of shown(standby.body)) expect(shownByOracle(code, k), `${path} standby ${code}`).toBe(true);
        for (const code of shown(bundle.body)) expect(shownByOracle(code, k), `${path} bundle ${code}`).toBe(true);
      }
    }
  }, 600_000);

  it('pins: a code search for every NG code shows it exactly when the oracle does, with the oracle\'s status, year-of-study note and GRO note, for each semester too when none is chosen', async () => {
    const ngCodes = c.modules.filter((m) => m.ng).map((m) => m.code);
    expect(ngCodes.length).toBeGreaterThan(1000);
    /** @type {string[]} */
    const wrong = [];
    let years = 0;
    let gros = 0;
    let semesterEntries = 0;
    for (const code of ngCodes) {
      const m = /** @type {NormalisedModule} */ (moduleOf.get(code));
      for (const k of COMBOS) {
        const { body } = await callJson(`/search?q=${code}&${k.qs}&mode=lexical&topK=5`, { fakes });
        if (shown(body).includes(code) !== shownByOracle(code, k)) wrong.push(`${code} ${k.qs}`);
        const card = body.results.find((/** @type {any} */ r) => r.code === code);
        if (!card) continue;
        const bad = entryWrong(m, card.exchange, k.sem, k.study);
        if (bad) wrong.push(bad);
        if (hasYear(card.exchange)) years++;
        gros += groCount(card.exchange);
        if (k.sem !== 'any') continue;
        for (const sem of /** @type {const} */ ([1, 2])) {
          const bySem = entryWrong(m, card.exchangeBySem?.[sem], sem, k.study);
          if (bySem) wrong.push(`exchangeBySem: ${bySem}`);
          semesterEntries++;
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(years).toBeGreaterThan(20);
    expect(gros).toBeGreaterThan(1000);
    expect(semesterEntries).toBeGreaterThan(5000);
  }, 600_000);

  it('the year-of-study note is on the bundle, the standby, a vector-only search and the mask route', async () => {
    const yearCodes = c.modules.filter((m) => m.ng && /must\s*be\s*(?:in\s*)?year\s*\d/i.test(m.prerequisite ?? ''));
    expect(yearCodes.length).toBeGreaterThanOrEqual(10);
    expect(yearCodes.filter((m) => yearNoteOf(m, 'ug1') !== null).length).toBeGreaterThanOrEqual(9);
    /** @type {string[]} */
    const wrong = [];
    let cards = 0;
    for (const m of yearCodes) {
      const prefix = m.code.slice(0, m.code.search(/\d/) + 2);
      for (const k of COMBOS) {
        for (const [q, extra, envOver] of /** @type {[string, string, Record<string, string>][]} */ ([
          [m.title, '', {}], [m.title, '&mode=vector', {}], [m.title, '', { DENSE_BACKEND: 'vectorize' }], [prefix, '', {}],
        ])) {
          const path = `/search?q=${encodeURIComponent(q)}&${k.qs}&topK=50${extra}`;
          const { body } = await callJson(path, { fakes, env: envOver });
          const card = body.results.find((/** @type {any} */ r) => r.code === m.code);
          if (!card) continue;
          cards++;
          const bad = entryWrong(m, card.exchange, k.sem, k.study);
          if (bad) wrong.push(`${path} ${envOver.DENSE_BACKEND ?? ''}: ${bad}`);
          if (k.sem === 'any') {
            for (const sem of /** @type {const} */ ([1, 2])) {
              const bySem = entryWrong(m, card.exchangeBySem?.[sem], sem, k.study);
              if (bySem) wrong.push(`${path} exchangeBySem: ${bySem}`);
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(cards).toBeGreaterThan(100);
  }, 600_000);

  it('/module/:code\'s exchange equals the oracle\'s (with both notes) for every offered code and every NG-listed code with no classes', async () => {
    /** @type {string[]} */
    const wrong = [];
    let entries = 0;
    /** @type {Set<string>} */
    const groCodes = new Set();
    for (const m of c.modules) {
      const { status, body } = await callJson(`/module/${m.code}`);
      if (status !== 200) { wrong.push(`${m.code}: HTTP ${status}`); continue; }
      for (const e of body.exchange) {
        const bad = entryWrong(m, e, e.sem, e.study);
        if (bad) wrong.push(`/module: ${bad}`);
        if (groCount(e)) groCodes.add(m.code);
        entries++;
      }
    }
    expect(groCodes.size).toBeGreaterThan(0);
    const classless = classlessModules();
    expect(classless.length).toBeGreaterThan(0);
    console.info(`module detail over production: GRO's note on ${groCodes.size} offered codes; ${classless.length} NG-listed codes with no classes`);
    for (const u of classless) {
      const { status, body } = await callJson(`/module/${u.code}`);
      if (status !== 404 || body.kind !== 'ng-listed') { wrong.push(`${u.code}: HTTP ${status} ${body.kind}`); continue; }
      for (const e of body.exchange) {
        const bad = entryWrong(/** @type {NormalisedModule} */ (u), e, e.sem, e.study);
        if (bad) wrong.push(`/module 404: ${bad}`);
        entries++;
      }
      for (const k of COMBOS) {
        const typed = await callJson(`/search?q=${u.code}&${k.qs}&mode=lexical&topK=5`, { fakes });
        if (shown(typed.body).includes(u.code)) wrong.push(`${u.code} ${k.qs}: ranked`);
        if (typed.body.noMatch?.reason !== 'ng-unscheduled') wrong.push(`${u.code} ${k.qs}: noMatch ${typed.body.noMatch?.reason}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(entries).toBe((c.modules.length + classless.length) * 15);
  }, 600_000);

  it('the shortlist over every offered code and every NG-listed code with no classes agrees with the oracle', async () => {
    const all = [...c.modules, ...classlessModules()];
    /** @type {typeof fetch} */
    const pageFetch = /** @type {any} */ ((/** @type {string} */ url) => call(String(url), { fakes }));
    const { wrong } = await shortlistAgainstOracle(/** @type {any[]} */ (all), pageFetch);
    expect(wrong).toEqual([]);
  }, 600_000);

  it('variants: no group shows a closed member', async () => {
    const { members } = groups();
    const ngGroups = [...members.values()].filter((ms) => ms.some((m) => moduleOf.get(m)?.ng));
    expect(ngGroups.length).toBeGreaterThan(0);
    for (const ms of ngGroups) {
      for (const k of COMBOS) {
        const { body } = await callJson(`/search?q=${encodeURIComponent(ms.join(' '))}&${k.qs}&topK=20`, { fakes });
        for (const code of shown(body)) expect(shownByOracle(code, k), `${ms.join(',')} ${k.qs} ${code}`).toBe(true);
      }
    }
  }, 300_000);

  it('related: a not-offered code\'s neighbours are never closed, on the bundle and the standby', async () => {
    const codes = /** @type {[string, string, string | null][]} */ (catalogueFile.rows).slice(0, 10).map(([code]) => code);
    let seen = 0;
    for (const code of codes) {
      for (const k of COMBOS) {
        for (const envOver of [{}, { DENSE_BACKEND: 'vectorize' }]) {
          const { body } = await callJson(`/search?q=${code}&${k.qs}`, { fakes, env: envOver });
          expect(body.noMatch?.reason, code).toBe('not-offered');
          for (const r of body.noMatch.related) expect(shownByOracle(r, k), `${code} ${k.qs} ${r}`).toBe(true);
          seen += body.noMatch.related.length;
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
  }, 300_000);
});
