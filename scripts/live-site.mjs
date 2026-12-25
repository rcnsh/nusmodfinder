// @ts-check
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { devices } from '@playwright/test';
import { GAP_MS, isApi } from './live-check-plan.mjs';

export const UA = devices['Desktop Chrome'].userAgent;
export const PAGE_TIMEOUT_MS = 180_000;
const WIRE = ['content-encoding', 'content-length', 'transfer-encoding'];

/** @param {unknown} err */
export const firstLine = (err) => String(/** @type {Error} */ (err)?.message ?? err).split('\n')[0];

/**
 * @typedef {{ status: number, headers: Record<string, string>, body: Buffer }} Answer
 * @typedef {{ check: string, pass: boolean, detail: string }} Outcome
 * @typedef {(kind: 'api' | 'asset', send: (started: number) => Promise<Answer>) => Promise<Answer>} Schedule
 */

export function createRecorder() {
  /** @type {Outcome[]} */
  const out = [];
  /** @param {string} check @param {string[]} problems @param {string} [ok] */
  const record = (check, problems, ok = 'ok') => {
    const o = { check, pass: problems.length === 0, detail: problems.length ? problems.join('; ') : ok };
    out.push(o);
    console.log(`${o.pass ? 'PASS' : 'FAIL'}  ${check}: ${o.detail}`);
  };
  return { out, record };
}

/** @returns {Schedule} */
function spacedStarts() {
  /** @type {{ api: ((at: number) => void)[], asset: ((at: number) => void)[] }} */
  const waiting = { api: [], asset: [] };
  let last = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  const pump = () => {
    if (timer || (!waiting.api.length && !waiting.asset.length)) return;
    timer = setTimeout(() => {
      timer = null;
      if (Date.now() - last >= GAP_MS) {
        const next = waiting.api.shift() ?? waiting.asset.shift();
        if (next) { last = Date.now(); next(last); }
      }
      pump();
    }, Math.max(0, last + GAP_MS - Date.now()));
  };
  return async (kind, send) => send(await new Promise((resolve) => { waiting[kind].push(resolve); pump(); }));
}

/** @returns {Schedule} */
function oneInFlight() {
  let last = 0;
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  return (_kind, send) => {
    const run = queue.then(async () => {
      while (Date.now() - last < GAP_MS) await new Promise((r) => setTimeout(r, last + GAP_MS - Date.now()));
      last = Date.now();
      return send(last);
    });
    queue = run.catch(() => {});
    return run;
  };
}

/**
 * @param {{ url: string, log: string, onSend?: (path: string) => void }} opts
 * @param {{ fetchFirst?: boolean }} [mode]
 */
export function createSite(opts, { fetchFirst = false } = {}) {
  const schedule = fetchFirst ? oneInFlight() : spacedStarts();
  /** @type {Map<string, Answer>} */
  const memory = new Map();
  /** @type {Map<string, Promise<Answer>>} */
  const pending = new Map();
  /** @type {string[]} */
  const unplanned = [];
  /** @type {{ path: string, status: number | null }[]} */
  const network = [];
  let n = 0;
  mkdirSync(dirname(opts.log), { recursive: true });
  /** @param {Record<string, unknown>} row */
  const log = (row) => appendFileSync(opts.log, `${JSON.stringify({ n: ++n, at: new Date().toISOString(), ...row })}\n`);

  /**
   * @param {string} pathAndQuery
   * @param {{ check: string, engine: string, send: () => Promise<Answer> }} how
   * @returns {Promise<Answer>}
   */
  async function fromNetwork(pathAndQuery, { check, engine, send }) {
    const path = new URL(pathAndQuery, opts.url).pathname;
    for (let attempt = 1; ; attempt++) {
      const res = await schedule(isApi(path) ? 'api' : 'asset', async (started) => {
        /** @type {{ path: string, status: number | null }} */
        const call = { path: pathAndQuery, status: null };
        network.push(call);
        opts.onSend?.(path);
        const row = { at: new Date(started).toISOString(), check, engine, path: pathAndQuery, source: 'network' };
        try {
          const r = await send();
          call.status = r.status;
          log({ ...row, status: r.status, ms: Date.now() - started, cache: r.headers['cf-cache-status'] ?? null, version: r.headers['x-app-version'] ?? null, attempt });
          if (fetchFirst) console.log(`  sent ${String(network.length).padStart(2)}  ${row.at}  GET ${pathAndQuery}  ${r.status}`);
          return r;
        } catch (err) {
          log({ ...row, status: null, ms: Date.now() - started, error: firstLine(err), attempt });
          throw err;
        }
      });
      if (res.status === 429 && attempt < 3) {
        const after = Number(res.headers['retry-after']);
        await new Promise((r) => setTimeout(r, Math.max(GAP_MS, Number.isFinite(after) ? after * 1000 : 0)));
        continue;
      }
      if (fetchFirst ? res.status !== 429 : res.status === 200) memory.set(pathAndQuery, res);
      return res;
    }
  }

  /**
   * @param {string} pathAndQuery
   * @param {Parameters<typeof fromNetwork>[1]} how
   * @returns {Promise<Answer>}
   */
  async function get(pathAndQuery, how) {
    const known = memory.get(pathAndQuery) ?? pending.get(pathAndQuery);
    if (known) {
      const held = await known;
      log({ check: how.check, engine: how.engine, path: pathAndQuery, source: 'memory', status: held.status });
      return held;
    }
    const fetching = fromNetwork(pathAndQuery, how);
    if (!fetchFirst) return fetching;
    pending.set(pathAndQuery, fetching);
    try {
      return await fetching;
    } finally {
      pending.delete(pathAndQuery);
    }
  }

  return {
    log, memory, unplanned, network,
    /**
     * @param {string} path
     * @param {string} check
     */
    fetch: (path, check) => get(path, {
      check, engine: 'node',
      send: async () => {
        const x = await fetch(`${opts.url}${path}`, { headers: { 'user-agent': UA }, redirect: 'manual' });
        return { status: x.status, headers: Object.fromEntries(x.headers), body: Buffer.from(await x.arrayBuffer()) };
      },
    }),
    /**
     * @param {import('@playwright/test').BrowserContext} context
     * @param {string} engine
     * @param {() => string} check
     */
    async route(context, engine, check) {
      await context.route('**/*', async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        const path = u.pathname + u.search;
        if (u.origin !== opts.url || req.method() !== 'GET') {
          log({ check: check(), engine, path: req.url(), source: 'refused', method: req.method() });
          await route.abort('blockedbyclient');
          return;
        }
        if (fetchFirst && isApi(u.pathname) && !memory.has(path)) {
          unplanned.push(`${engine} ${path}`);
          log({ check: check(), engine, path, source: 'refused', why: 'not fetched first' });
          await route.abort('blockedbyclient');
          return;
        }
        let res;
        try {
          res = await get(path, {
            check: check(), engine,
            send: async () => {
              const r = await route.fetch({ maxRedirects: 0 });
              return { status: r.status(), headers: r.headers(), body: await r.body() };
            },
          });
        } catch {
          await route.abort('failed').catch(() => {});
          return;
        }
        const headers = Object.fromEntries(Object.entries(res.headers).filter(([k]) => !WIRE.includes(k.toLowerCase())));
        await route.fulfill({ status: res.status, headers, body: res.body }).catch(() => {});
      });
    },
  };
}
