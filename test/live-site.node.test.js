// @ts-check
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSite } from '../scripts/live-site.mjs';

const GAP = 60;
vi.mock('../scripts/live-check-plan.mjs', async (original) => ({ .../** @type {object} */ (await original()), GAP_MS: 60 }));

const URL_ = 'https://site.example';
/** @type {string} */
let dir;
/** @type {{ path: string, at: number }[]} */
let sent;
let inFlight = 0;
let most = 0;
/** @type {Record<string, number[]>} */
let statuses;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vnm-live-site-'));
  sent = [];
  inFlight = 0;
  most = 0;
  statuses = {};
});
afterEach(() => { vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); });

/** @param {string} path */
async function answer(path) {
  sent.push({ path, at: Date.now() });
  most = Math.max(most, ++inFlight);
  await new Promise((r) => { setTimeout(r, GAP * 3); });
  inFlight--;
  return statuses[path]?.shift() ?? 200;
}

/** @param {{ fetchFirst?: boolean }} [mode] */
async function site(mode) {
  /** @type {string[]} */
  const counted = [];
  const s = createSite({ url: URL_, log: join(dir, 'log.jsonl'), onSend: (p) => counted.push(p) }, mode);
  vi.stubGlobal('fetch', async (/** @type {string} */ u) => new Response('body', { status: await answer(u.slice(URL_.length)) }));
  /** @type {(route: any) => Promise<void>} */
  let handler = async () => {};
  await s.route(/** @type {any} */ ({ route: async (/** @type {string} */ _p, /** @type {typeof handler} */ h) => { handler = h; } }), 'chromium', () => 'test');
  const page = async (/** @type {string} */ url) => {
    let result = '';
    await handler({
      request: () => ({ url: () => url, method: () => 'GET' }),
      fetch: async () => { const status = await answer(url.slice(URL_.length)); return { status: () => status, headers: () => ({ 'content-encoding': 'br', etag: 'x' }), body: async () => Buffer.from('body') }; },
      abort: async (/** @type {string} */ why) => { result = why; },
      fulfill: async (/** @type {any} */ r) => { result = `${r.status} ${Object.keys(r.headers).join()}`; },
    });
    return result;
  };
  return { s, page, counted };
}
const paths = () => sent.map((x) => x.path);
const gaps = () => sent.slice(1).map((x, i) => x.at - sent[i].at);

describe('live-check\'s requests', () => {
  it('start apart but overlap, API calls ahead of files, and only a 200 is remembered', async () => {
    const { s, page, counted } = await site();
    statuses['/module/AA1'] = [404];
    await Promise.all([page(`${URL_}/a.js`), page(`${URL_}/b.js`), page(`${URL_}/module/AA1`)]);
    expect(paths()).toEqual(['/module/AA1', '/a.js', '/b.js']);
    expect(Math.min(...gaps())).toBeGreaterThanOrEqual(GAP);
    expect(most).toBeGreaterThan(1);
    expect(counted).toEqual(paths());
    expect([...s.memory.keys()]).toEqual(['/a.js', '/b.js']);
    expect(await page('https://elsewhere.example/x')).toBe('blockedbyclient');
    expect(sent).toHaveLength(3);
  });
});

describe('live-shortlist\'s requests (fetchFirst)', () => {
  it('go one at a time, share a call in flight, wait out a 429, remember a 404 and refuse an API call not fetched first', async () => {
    const { s, page } = await site({ fetchFirst: true });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    statuses['/module/AA1'] = [429, 404];
    await s.fetch('/module/AA1', 'fetch');
    expect(await page(`${URL_}/module/AA1`)).toMatch(/^404 /);
    expect(await Promise.all([page(`${URL_}/a.js`), page(`${URL_}/a.js`), page(`${URL_}/b.js`)])).toEqual(['200 etag', '200 etag', '200 etag']);
    expect(await page(`${URL_}/module/BB2`)).toBe('blockedbyclient');
    expect(paths()).toEqual(['/module/AA1', '/module/AA1', '/a.js', '/b.js']);
    expect(most).toBe(1);
    expect(s.network.map((c) => c.status)).toEqual([429, 404, 200, 200]);
    expect(s.unplanned).toEqual(['chromium /module/BB2']);
    expect(readFileSync(join(dir, 'log.jsonl'), 'utf8').trim().split('\n')).toHaveLength(7);
  });
});
