// @ts-check
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import cardsFile from './fixtures/cards.json';
import { HASHES_SQL } from '../src/admin-hashes.js';
import { cards } from '../src/cards.js';
import { RESULT_COLUMNS } from '../src/modules.js';
import { VERSION_MEMORY_MS, forgetCardsMatch } from '../src/search.js';
import { TEST_INGEST_SECRET, adminCall, callJson, fixture, seed } from './helpers.js';
import { recordingDb } from './regressions/support.js';

const PATHS = ['q=start-up%20internship&mode=lexical', 'q=machine%20learning', 'q=machine%20learning&topK=50', 'q=cs1010s', 'q=acc1701xa&sem=1', 'q=tr32',
  'q=nus%20college&ng=1&study=ug2&sem=1', 'q=statistics&ng=1&study=ug3', 'q=programming&level=3&mode=vector', 'q=ee4407'];
/** @param {import('./regressions/support.js').DbCall[]} log */
const rowReads = (log) => log.filter((c) => c.sql.startsWith('SELECT code, title') && c.sql.includes('WHERE code IN ('));
const storedVersion = () => env.DB.prepare("SELECT value FROM meta WHERE key = 'data_version'").first('value');

describe('result cards in the Worker', () => {
  /** @type {import('./fakes.js').Fakes} */
  let fakes;
  beforeAll(async () => { fakes = await seed({ facets: true }); });

  it('every card is the row D1 holds, value for value', async () => {
    const { results } = await env.DB.prepare(`SELECT ${RESULT_COLUMNS} FROM modules`).all();
    expect(results).toHaveLength(cardsFile.count);
    for (const row of results) expect(cards().get(String(row.code)), String(row.code)).toEqual(row);
    expect(await storedVersion()).toBe(cardsFile.dataVersion);
  });

  it.each(PATHS)('%s answers from the cards exactly what it answers from D1', async (query) => {
    /** @type {import('./regressions/support.js').DbCall[]} */
    const log = [];
    const fromCards = await callJson(`/search?${query}`, { fakes, env: { DB: recordingDb(log) } });
    expect(rowReads(log)).toEqual([]);
    const fromD1 = await callJson(`/search?${query}`, { fakes, env: { DB: recordingDb([], { hang: (sql) => sql.includes('FROM meta WHERE key') }) } });
    expect(fromCards.status).toBe(200);
    expect(fromD1.body).toEqual(fromCards.body);
  });

  it('a failing version read falls back to D1', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    /** @type {import('./regressions/support.js').DbCall[]} */
    const log = [];
    const db = recordingDb(log);
    const broken = { ...db, withSession: (/** @type {any} */ c) => {
      const session = db.withSession(c);
      return { ...session, prepare: (/** @type {string} */ sql) => { if (sql.includes('FROM meta')) throw new Error('meta down'); return session.prepare(sql); } };
    } };
    const { status, body } = await callJson('/search?q=start-up%20internship&mode=lexical', { fakes, env: { DB: broken } });
    expect(status).toBe(200);
    expect(body.count).toBeGreaterThan(0);
    expect(rowReads(log)).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('meta down'));
    warn.mockRestore();
  });
});

describe('the remembered version check', () => {
  /** @type {import('./fakes.js').Fakes} */
  let fakes;
  beforeAll(async () => { fakes = await seed({ facets: true }); });
  afterEach(() => { vi.useRealTimers(); });
  /** @param {string} query */
  const versionReads = async (query) => {
    /** @type {import('./regressions/support.js').DbCall[]} */
    const log = [];
    const { body } = await callJson(`/search?mode=lexical&q=${query}`, { fakes, env: { DB: recordingDb(log) }, keepVersion: true });
    expect(body.count).toBeGreaterThan(0);
    return log.filter((c) => c.sql.includes('FROM meta')).length;
  };

  it('a match is remembered for 30 s, then read again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    forgetCardsMatch();
    expect(await versionReads('machine%20learning')).toBe(1);
    expect(await versionReads('statistics')).toBe(0);
    vi.setSystemTime(Date.now() + VERSION_MEMORY_MS);
    expect(await versionReads('programming')).toBe(1);
  });

  it('a mismatch is never remembered', async () => {
    forgetCardsMatch();
    await env.DB.prepare("UPDATE meta SET value = 'other' WHERE key = 'data_version'").run();
    expect(await versionReads('machine%20learning')).toBe(1);
    expect(await versionReads('statistics')).toBe(1);
  });
});

describe('cards D1 has moved past', () => {
  /** @type {import('./fakes.js').Fakes} */
  let fakes;
  beforeAll(async () => { fakes = await seed({ facets: true }); });
  const target = /** @type {NormalisedModule} */ (fixture.modules.find((m) => m.code === 'CS3244'));
  const title = async () => (await callJson('/search?q=machine%20learning&mode=lexical&topK=50', { fakes })).body.results.find((/** @type {any} */ r) => r.code === target.code)?.title;

  it('an ingest write drops the version at once, and the new row is served, also after the rebuild', async () => {
    expect(await title()).toBe(target.title);
    const res = await adminCall('/admin/ingest?d1Only=1', fakes, { modules: [{ ...target, title: 'Machine Learning Renamed' }] });
    expect(res.status).toBe(200);
    expect(await storedVersion()).toBeNull();
    expect(await title()).toBe('Machine Learning Renamed');
    await adminCall('/admin/facets', fakes, {});
    expect(await storedVersion()).not.toBe(cardsFile.dataVersion);
    expect(await title()).toBe('Machine Learning Renamed');
  });

  it('a write during the facets rebuild leaves no version', async () => {
    await adminCall('/admin/ingest?d1Only=1', fakes, { modules: [target] });
    let raced = false;
    const db = { batch: env.DB.batch.bind(env.DB), prepare: (/** @type {string} */ sql) => {
      const stmt = env.DB.prepare(sql);
      if (sql !== HASHES_SQL) return stmt;
      return { all: async () => {
        const rows = await stmt.all();
        raced = true;
        await adminCall('/admin/ingest?d1Only=1', fakes, { modules: [{ ...target, title: 'Machine Learning Renamed' }] });
        return rows;
      } };
    } };
    const res = await callJson('/admin/facets', { fakes, env: { DB: db, INGEST_SECRET: TEST_INGEST_SECRET }, init: { method: 'POST', headers: { authorization: `Bearer ${TEST_INGEST_SECRET}` } } });
    expect(raced).toBe(true);
    expect(res.body.dataVersion).toBeNull();
    expect(await storedVersion()).toBeNull();
    expect(await title()).toBe('Machine Learning Renamed');
  });

  it('a row changed behind its hash leaves no version to match', async () => {
    await adminCall('/admin/ingest?d1Only=1', fakes, { modules: [target] });
    await adminCall('/admin/facets', fakes, {});
    expect(await storedVersion()).toBe(cardsFile.dataVersion);
    await env.DB.prepare("UPDATE modules SET credits = 99 WHERE code = 'CS3244'").run();
    await adminCall('/admin/facets', fakes, {});
    expect(await storedVersion()).toBeNull();
    await adminCall('/admin/ingest?d1Only=1', fakes, { modules: [target] });
    await adminCall('/admin/facets', fakes, {});
  });

  it.each(['/admin/delete?d1Only=1', '/admin/delete'])('%s drops the version', async (path) => {
    await adminCall('/admin/facets', fakes, {});
    expect(await storedVersion()).not.toBeNull();
    expect((await adminCall(path, fakes, { codes: [target.code] })).status).toBe(200);
    expect(await storedVersion()).toBeNull();
    expect(await title()).toBeUndefined();
  });
});
