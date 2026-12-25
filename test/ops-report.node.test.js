// @ts-check
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { previousMonth } from '../scripts/months.mjs';
import {
  ALLOWANCES, ANALYTICS_RETENTION_DAYS, GRAPHQL_URL, MIN_SPACING_MS, monthWindow, opsReport,
} from '../scripts/ops-report.mjs';

const TOKEN = 'cf-test-token-0123456789abcdefSECRET';
const DB = 'de4527ff-19ec-4a5b-9c5c-4d1791078b25';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const ENV = { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
const COMMIT = { sha: 'a'.repeat(40), dirty: false, diffSha256: null };
const KEEP_ALL = { retentionDays: 100_000 };

/** @type {string} */
let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'vnm-opsreport-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** @param {{ scale?: number, over?: Record<string, unknown>, errors?: unknown[] }} [o] */
function answer({ scale = 1, over = {}, errors } = {}) {
  const s = (/** @type {number} */ n) => Math.round(n * scale);
  const account = {
    workersAccount: [
      { dimensions: { scriptName: 'nusmodfinder' }, sum: { requests: s(182), errors: 0, cpuTimeUs: s(2_900_000) } },
      { dimensions: { scriptName: 'other-worker' }, sum: { requests: s(374_288), errors: s(3), cpuTimeUs: s(4_361_911_000) } },
    ],
    worker: [{
      dimensions: { scriptName: 'nusmodfinder' },
      sum: { requests: s(182), errors: 0, cpuTimeUs: s(2_900_000) },
      quantiles: { cpuTimeP50: 9145, cpuTimeP99: 34152 },
    }],
    workerStatus: [
      { dimensions: { httpResponseStatus: 200 }, sum: { requests: s(159) } },
      { dimensions: { httpResponseStatus: 404 }, sum: { requests: s(23) } },
    ],
    d1: [
      { dimensions: { databaseId: DB }, sum: { rowsRead: s(926_418), rowsWritten: s(214_109), readQueries: s(5000), writeQueries: s(300) } },
      { dimensions: { databaseId: 'other-db' }, sum: { rowsRead: s(17_209_739), rowsWritten: s(365_188), readQueries: s(90_000), writeQueries: s(4000) } },
    ],
    ai: [
      { dimensions: { date: '2026-10-03' }, sum: { totalNeurons: 2394.7 * scale } },
      { dimensions: { date: '2026-10-04' }, sum: { totalNeurons: 70.2 * scale } },
    ],
    ...over,
  };
  return { data: { viewer: { accounts: [account] } }, ...(errors ? { errors } : {}) };
}

/**
 * @param {unknown[]} answers
 * @param {string} [at]
 */
function fakeCloudflare(answers, at = '2026-11-12T03:00:00Z') {
  let t = Date.parse(at);
  /** @type {{ url: string, init: RequestInit, at: number, body: any }[]} */
  const calls = [];
  /** @type {typeof fetch} */
  const fetchImpl = async (input, init = {}) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url: String(input), init, at: t, body });
    const a = /** @type {any} */ (answers[Math.min(calls.length - 1, answers.length - 1)]);
    const { status, body: out } = a && typeof a.status === 'number' ? a : { status: 200, body: a };
    return new Response(typeof out === 'string' ? out : JSON.stringify(out), { status, headers: { 'content-type': 'application/json' } });
  };
  return {
    calls,
    fetchImpl,
    now: () => new Date(t),
    sleep: async (/** @type {number} */ ms) => { t += ms; },
  };
}

/**
 * @param {string[]} argv
 * @param {ReturnType<typeof fakeCloudflare>} cf
 * @param {{ env?: Record<string, string | undefined>, exec?: import('../scripts/d1-read.mjs').Exec, retentionDays?: number }} [o]
 */
async function run(argv, cf, { env = ENV, exec, retentionDays = KEEP_ALL.retentionDays } = {}) {
  /** @type {string[]} */
  const logs = [];
  const result = await opsReport(argv, {
    env, exec: exec ?? (async () => { throw new Error('exec must not run when the env has a token and an account'); }),
    accountCacheFile: join(dir, 'no-wrangler-account.json'),
    fetchImpl: cf.fetchImpl, sleep: cf.sleep, now: cf.now, log: (l) => logs.push(l),
    outDir: join(dir, 'ops'), runsDir: join(dir, 'runs'), databaseId: DB, commit: COMMIT, retentionDays,
  });
  const runs = existsSync(join(dir, 'runs')) ? readdirSync(join(dir, 'runs')) : [];
  const record = runs.length === 1 ? readFileSync(join(dir, 'runs', runs[0]), 'utf8') : null;
  const report = result.path ? readFileSync(result.path, 'utf8') : null;
  return { result, logs, runs, record, report };
}

describe('the month', () => {
  it('a past month is complete, from its first second to its last', () => {
    expect(monthWindow('2026-10', new Date('2026-11-12T03:00:00Z'), KEEP_ALL)).toMatchObject({
      month: '2026-10', from: '2026-10-01T00:00:00Z', to: '2026-10-31T23:59:59Z', dateFrom: '2026-10-01', dateTo: '2026-10-31', complete: true,
    });
  });

  it('the current month runs to now and is not complete', () => {
    const w = monthWindow('2026-11', new Date('2026-11-12T03:00:00Z'), KEEP_ALL);
    expect(w).toMatchObject({ from: '2026-11-01T00:00:00Z', to: '2026-11-12T03:00:00Z', dateFrom: '2026-11-01', dateTo: '2026-11-12', complete: false });
    expect(w.covered).toBeCloseTo((11 * 24 + 3) / (30 * 24), 6);
  });

  it('refuses a future month and a malformed one', () => {
    expect(() => monthWindow('2026-12', new Date('2026-11-12T03:00:00Z'))).toThrow(/future/);
    expect(() => monthWindow('2026-13', new Date('2026-11-12T03:00:00Z'))).toThrow(/yyyy-mm/);
    expect(() => monthWindow('26-11', new Date('2026-11-12T03:00:00Z'))).toThrow(/yyyy-mm/);
  });

  it('starts no earlier than Cloudflare keeps analytics: 31 days before today, at midnight UTC', () => {
    expect(ANALYTICS_RETENTION_DAYS).toBe(31);
    const w = monthWindow('2026-11', new Date('2026-12-04T05:25:00Z'));
    expect(w).toMatchObject({ from: '2026-11-03T00:00:00Z', to: '2026-11-30T23:59:59Z', dateFrom: '2026-11-03', complete: true, clipped: true });
    expect(w.covered).toBeCloseTo(28 / 30, 6);
    expect(monthWindow('2026-11', new Date('2026-12-01T01:41:00Z'))).toMatchObject({ from: '2026-11-01T00:00:00Z', clipped: false, covered: 1 });
  });

  it('refuses a month wholly older than Cloudflare keeps', () => {
    expect(() => monthWindow('2026-10', new Date('2026-12-04T05:25:00Z'))).toThrow(/older than Cloudflare's analytics keep/);
  });

  it('the previous month crosses a year', () => {
    expect(previousMonth('2026-11')).toBe('2026-10');
    expect(previousMonth('2027-01')).toBe('2026-12');
  });
});

describe('the allowances', () => {
  it('are Workers Paid\'s included amounts, in one constant', () => {
    expect(ALLOWANCES).toEqual({
      workerRequests: 10_000_000, workerCpuMs: 30_000_000, d1RowsRead: 25_000_000_000, d1RowsWritten: 50_000_000, neuronsPerDay: 10_000,
    });
  });
});

describe('the report from fixture GraphQL answers', () => {
  it('gives the expected report: account-wide against the allowances, this Worker\'s share, D1, neurons', async () => {
    const cf = fakeCloudflare([answer(), answer({ scale: 0.5 })]);
    const { result, report, logs } = await run(['--month', '2026-10'], cf);
    expect(result.exitCode).toBe(0);
    expect(result.path).toBe(join(dir, 'ops', '2026-10.md'));
    const r = /** @type {string} */ (report);
    expect(r).toMatch(/^# Usage report: 2026-10\n/);
    expect(r).toContain('2026-10-01 to 2026-10-31 (UTC), the whole month');
    expect(r).toMatch(/\| Worker requests \| 374,470 \| 10,000,000 a month \| 3\.7% \|/);
    expect(r).toMatch(/\| Worker CPU \| 4,364,811 ms \| 30,000,000 ms a month \| 14\.5% \|/);
    expect(r).toMatch(/\| D1 rows read \| 18,136,157 \| 25,000,000,000 a month \| 0\.07% \|/);
    expect(r).toMatch(/\| D1 rows written \| 579,297 \| 50,000,000 a month \| 1\.2% \|/);
    expect(r).toMatch(/\| Workers AI neurons, busiest day \| 2,394\.7 \(2026-10-03\) \| 10,000 a day \| 23\.9% \|/);
    expect(r).toMatch(/\| Requests \| 182 \| 0\.05% of the account's \|/);
    expect(r).toMatch(/\| CPU \| 2,900 ms \| 0\.07% of the account's \|/);
    expect(r).toMatch(/\| CPU per request, p50 \/ p99 \| 9\.1 ms \/ 34\.2 ms \|/);
    expect(r).toMatch(/\| Errors \(exceptions\) \| 0 \|/);
    expect(r).toMatch(/\| 200 \| 159 \|\n\| 404 \| 23 \|/);
    expect(r).toMatch(/\| `nusmods-apac` rows read \| 926,418 \| 5\.1% of the account's \|/);
    expect(r).toMatch(/calendar month/);
    expect(r).toMatch(/renewal date[^\n]*isn't readable/);
    expect(r).toMatch(/## Flags\n/);
    expect(r).toMatch(/- Worker requests grew 100% on 2026-09 \(187,235 → 374,470\)/);
    expect(logs.join('\n')).toContain('2026-10.md');
  });

  it('a missing dataset is reported as missing, not zero', async () => {
    const errors = [{ message: 'not authorized for d1AnalyticsAdaptiveGroups', path: ['viewer', 'accounts', 0, 'd1'] }];
    const cf = fakeCloudflare([answer({ over: { d1: null }, errors }), answer()]);
    const { result, report, record } = await run(['--month', '2026-10'], cf);
    const r = /** @type {string} */ (report);
    expect(r).toMatch(/\| D1 rows read \| missing: not authorized for d1AnalyticsAdaptiveGroups \|/);
    expect(r).toMatch(/\| D1 rows written \| missing/);
    expect(r).not.toMatch(/\| D1 rows read \| 0 \|/);
    expect(r).toMatch(/\| Worker requests \| 374,470 \|/);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(/** @type {string} */ (record))).toMatchObject({ outcome: 'failed', details: { missing: ['d1'] } });
  });

  it('an empty dataset is zero, not missing', async () => {
    const cf = fakeCloudflare([answer({ over: { ai: [] } }), answer({ over: { ai: [] } })]);
    const { report } = await run(['--month', '2026-10'], cf);
    expect(report).toMatch(/\| Workers AI neurons, busiest day \| 0 \| 10,000 a day \| 0\.0% \|/);
  });

  it('a whole answer that fails leaves every dataset missing, and says why', async () => {
    const cf = fakeCloudflare([{ status: 500, body: 'upstream error' }, answer()]);
    const { result, report } = await run(['--month', '2026-10'], cf);
    expect(report).toMatch(/\| Worker requests \| missing: HTTP 500/);
    expect(report).toMatch(/\| D1 rows read \| missing: HTTP 500/);
    expect(result.exitCode).toBe(1);
  });

  it('flags anything above 25% of its allowance', async () => {
    const over = {
      workersAccount: [{ dimensions: { scriptName: 'x' }, sum: { requests: 374_470, errors: 0, cpuTimeUs: 9_000_000_000 } }],
      ai: [{ dimensions: { date: '2026-10-09' }, sum: { totalNeurons: 3000 } }],
    };
    const cf = fakeCloudflare([answer({ over }), answer({ over })]);
    const { report } = await run(['--month', '2026-10'], cf);
    const flags = /** @type {string} */ (report).split('## Flags\n')[1];
    expect(flags).toMatch(/- Worker CPU is at 30\.0% of its allowance \(above 25%\)/);
    expect(flags).toMatch(/- Workers AI neurons, busiest day is at 30\.0% of its allowance \(above 25%\)/);
    expect(flags).not.toMatch(/Worker requests is at/);
    expect(flags).not.toMatch(/grew/);
  });

  it('flags growth in this Worker\'s exceptions, CPU p99 and error responses too', async () => {
    const worse = {
      worker: [{ dimensions: { scriptName: 'nusmodfinder' }, sum: { requests: 182, errors: 50, cpuTimeUs: 2_900_000 }, quantiles: { cpuTimeP50: 9145, cpuTimeP99: 80_000 } }],
      workerStatus: [{ dimensions: { httpResponseStatus: 200 }, sum: { requests: 109 } }, { dimensions: { httpResponseStatus: 404 }, sum: { requests: 23 } },
        { dimensions: { httpResponseStatus: 500 }, sum: { requests: 50 } }],
    };
    const cf = fakeCloudflare([answer({ over: worse }), answer()]);
    const { report } = await run(['--month', '2026-10'], cf);
    const flags = /** @type {string} */ (report).split('## Flags\n')[1];
    expect(flags).toMatch(/- nusmodfinder's exceptions grew from zero on 2026-09 \(0 → 50\)/);
    expect(flags).toMatch(/- nusmodfinder's CPU per request, p99 grew 134% on 2026-09 \(34\.2 ms → 80 ms\)/);
    expect(flags).toMatch(/- nusmodfinder's 5xx responses grew from zero on 2026-09 \(0 → 50\)/);
    expect(flags).not.toMatch(/4xx responses grew|p50 grew/);
  });

  it('a month in progress is projected before it is compared', async () => {
    const cf = fakeCloudflare([answer(), answer()]);
    const { report } = await run(['--month', '2026-11'], cf);
    expect(report).toContain('2026-11-01 to 2026-11-12 03:00 (UTC), month to date');
    expect(report).toMatch(/- Worker requests grew 170% on 2026-10, projected over the whole month \(374,470 → 1,009,807\)/);
  });

  it('no flags is said in words', async () => {
    const cf = fakeCloudflare([answer(), answer()]);
    const { report } = await run(['--month', '2026-10'], cf);
    expect(report).toMatch(/## Flags\n\nNone: nothing is above 25% of its allowance, and nothing grew on 2026-09\./);
  });
});

describe('the calls', () => {
  it('one combined query per month, this month and the last, at least 4 s apart, with the token only in the header', async () => {
    const cf = fakeCloudflare([answer(), answer()]);
    await run(['--month', '2026-10'], cf);
    expect(cf.calls).toHaveLength(2);
    expect(cf.calls.every((c) => c.url === GRAPHQL_URL && c.init.method === 'POST')).toBe(true);
    expect(cf.calls[1].at - cf.calls[0].at).toBeGreaterThanOrEqual(MIN_SPACING_MS);
    for (const c of cf.calls) {
      expect(new Headers(c.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(JSON.stringify(c.body)).not.toContain(TOKEN);
      expect(c.body.variables.accountTag).toBe(ACCOUNT);
      expect(c.body.variables.script).toBe('nusmodfinder');
    }
    expect(cf.calls[0].body.variables).toMatchObject({ from: '2026-10-01T00:00:00Z', to: '2026-10-31T23:59:59Z', dateFrom: '2026-10-01', dateTo: '2026-10-31' });
    expect(cf.calls[1].body.variables).toMatchObject({ from: '2026-09-01T00:00:00Z', dateTo: '2026-09-30' });
    const q = cf.calls[0].body.query;
    for (const f of ['workersInvocationsAdaptive', 'cpuTimeUs', 'cpuTimeP50', 'cpuTimeP99', 'httpResponseStatus', 'd1AnalyticsAdaptiveGroups',
      'rowsRead', 'rowsWritten', 'databaseId', 'aiInferenceAdaptiveGroups', 'totalNeurons', 'date_geq', 'datetime_geq']) expect(q).toContain(f);
  });

  it('without CLOUDFLARE_ACCOUNT_ID, takes the one account `wrangler whoami` lists (resolveAccountId)', async () => {
    const cf = fakeCloudflare([answer(), answer()]);
    /** @type {string[][]} */
    const ran = [];
    /** @type {import('../scripts/d1-read.mjs').Exec} */
    const exec = async (cmd, args) => { ran.push([cmd, ...args]); return { code: 0, stdout: JSON.stringify({ accounts: [{ id: 'f'.repeat(32), name: 'x' }] }) }; };
    await run(['--month', '2026-10'], cf, { env: { CLOUDFLARE_API_TOKEN: TOKEN }, exec });
    expect(ran).toEqual([['npx', 'wrangler', 'whoami', '--json']]);
    expect(cf.calls[0].body.variables.accountTag).toBe('f'.repeat(32));
  });

  it('with no account to be found, refuses before any call, and says which variable to set', async () => {
    const cf = fakeCloudflare([answer(), answer()]);
    const { result, logs, record } = await run(['--month', '2026-10'], cf, { env: { CLOUDFLARE_API_TOKEN: TOKEN }, exec: async () => ({ code: 1, stdout: '' }) });
    expect(result.exitCode).toBe(1);
    expect(cf.calls).toHaveLength(0);
    expect(logs.join('\n')).toMatch(/CLOUDFLARE_ACCOUNT_ID/);
    expect(JSON.parse(/** @type {string} */ (record))).toMatchObject({ outcome: 'failed', requests: {} });
  });

  it('writes one run record, each GraphQL call a request, with no token and no account id', async () => {
    const cf = fakeCloudflare([answer(), answer()]);
    const { runs, record } = await run(['--month', '2026-10'], cf);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatch(/^\d{8}T\d{6}Z-ops-report-[0-9a-f]{4}\.json$/);
    const rec = JSON.parse(/** @type {string} */ (record));
    expect(rec).toMatchObject({ script: 'ops:report', args: ['--month', '2026-10'], requests: { '/client/v4/graphql': 2 }, outcome: 'ok', exitCode: 0 });
    expect(rec.details).toMatchObject({ month: '2026-10', report: expect.stringMatching(/2026-10\.md$/), flags: expect.any(Number) });
    expect(record).not.toContain(TOKEN);
    expect(record).not.toContain(ACCOUNT);
  });
});

describe('the token', () => {
  it('otherwise comes from `npx wrangler auth token --json` (resolveToken), sent only in the header', async () => {
    const cf = fakeCloudflare([answer(), answer()]);
    /** @type {string[][]} */
    const ran = [];
    /** @type {import('../scripts/d1-read.mjs').Exec} */
    const exec = async (cmd, args) => { ran.push([cmd, ...args]); return { code: 0, stdout: JSON.stringify({ type: 'oauth', token: TOKEN }) }; };
    const { report, record, logs } = await run(['--month', '2026-10'], cf, { env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, exec });
    expect(ran).toEqual([['npx', 'wrangler', 'auth', 'token', '--json']]);
    expect(new Headers(cf.calls[0].init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    for (const text of [report, record, logs.join('\n')]) expect(text).not.toContain(TOKEN);
  });

  it('a failed wrangler fails the run with the fix named, and nothing it printed', async () => {
    const cf = fakeCloudflare([answer()]);
    const { result, logs, record } = await run(['--month', '2026-10'], cf, { env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, exec: async () => ({ code: 1, stdout: TOKEN }) });
    expect(result.exitCode).toBe(1);
    expect(cf.calls).toHaveLength(0);
    expect(logs.join('\n')).toMatch(/wrangler login|CLOUDFLARE_API_TOKEN/);
    for (const text of [record, logs.join('\n')]) expect(text).not.toContain(TOKEN);
  });

  it('is never printed, logged or written, even when the API echoes it back', async () => {
    const echo = { status: 400, body: { errors: [{ message: `bad token ${TOKEN}` }] } };
    const cf = fakeCloudflare([echo, echo]);
    /** @type {import('../scripts/d1-read.mjs').Exec} */
    const exec = async () => ({ code: 0, stdout: JSON.stringify({ token: TOKEN }) });
    const { report, record, logs } = await run(['--month', '2026-10'], cf, { env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT }, exec });
    for (const text of [report, record, logs.join('\n')]) {
      expect(text).not.toContain(TOKEN);
    }
    expect(report).toContain('[redacted]');
  });

  it('refuses a --token flag rather than putting a token in the run record\'s args', async () => {
    const cf = fakeCloudflare([answer()]);
    await expect(opsReport(['--month', '2026-10', '--token', TOKEN], {
      env: {}, exec: async () => ({ code: 0, stdout: TOKEN }), fetchImpl: cf.fetchImpl, sleep: cf.sleep, now: cf.now, log: () => {},
      outDir: join(dir, 'ops'), runsDir: join(dir, 'runs'), databaseId: DB, commit: COMMIT,
    })).resolves.toMatchObject({ exitCode: 2 });
    expect(cf.calls).toHaveLength(0);
  });
});

describe('Cloudflare\'s 31 days of analytics', () => {
  it('a late report reads what is kept, says so, and skips a previous month too little of which is left', async () => {
    const cf = fakeCloudflare([answer()], '2026-12-04T05:25:00Z');
    const { result, report, record } = await run(['--month', '2026-11'], cf, { retentionDays: ANALYTICS_RETENTION_DAYS });
    expect(result.exitCode).toBe(0);
    expect(cf.calls).toHaveLength(1);
    expect(cf.calls[0].body.variables).toMatchObject({ from: '2026-11-03T00:00:00Z', dateFrom: '2026-11-03', dateTo: '2026-11-30' });
    const r = /** @type {string} */ (report);
    expect(r).toContain('2026-11-03 to 2026-11-30 (UTC), to the end of the month; the days before are older than Cloudflare\'s analytics keep, so totals cover 93.3% of the month');
    expect(r).toContain('2026-10 is not compared: less than 25% of it is within the 31 days before today that Cloudflare\'s analytics still answer for.');
    expect(r).toContain('None: nothing is above 25% of its allowance.');
    expect(r).not.toMatch(/could not be read/);
    expect(JSON.parse(/** @type {string} */ (record))).toMatchObject({ outcome: 'ok', read: [{ estimate: 1, actual: 1 }] });
  });

  it('a previous month partly kept is projected over its whole month before it is compared', async () => {
    const cf = fakeCloudflare([answer(), answer({ scale: 0.5 })], '2026-11-20T00:00:00Z');
    const { report } = await run(['--month', '2026-11'], cf, { retentionDays: ANALYTICS_RETENTION_DAYS });
    expect(cf.calls[1].body.variables).toMatchObject({ from: '2026-10-20T00:00:00Z', to: '2026-10-31T23:59:59Z' });
    const r = /** @type {string} */ (report);
    expect(r).toContain('2026-10 is read from 2026-10-20, the oldest day Cloudflare\'s analytics keep, and its totals are projected over its whole month; the busiest day and the CPU quantiles are not compared.');
    expect(r).not.toMatch(/busiest day grew|p50 grew|p99 grew/);
    expect(r).toMatch(/- Worker requests grew 22% on 2026-10, projected over the whole month \(483,690 → 591,268\)/);
  });

  it('flags a total that is under 25% of its allowance in the days kept but over it projected over the whole month', async () => {
    const over = { workersAccount: [{ dimensions: { scriptName: 'x' }, sum: { requests: 1000, errors: 0, cpuTimeUs: 7_200_000_000 } }] };
    const cf = fakeCloudflare([answer({ over })], '2026-12-04T05:25:00Z');
    const { report } = await run(['--month', '2026-11'], cf, { retentionDays: ANALYTICS_RETENTION_DAYS });
    expect(report).toMatch(/- Worker CPU is at 25\.7% of its allowance projected over the whole month \(above 25%\)/);
  });

  it('compares nothing for a current month with no time in it yet', async () => {
    const cf = fakeCloudflare([answer(), answer()], '2026-12-01T00:00:00Z');
    const { report } = await run([], cf, { retentionDays: ANALYTICS_RETENTION_DAYS });
    expect(report).not.toMatch(/Infinity|NaN|^- .* grew /m);
  });

  it('refuses a month wholly older than Cloudflare keeps, before any call', async () => {
    const cf = fakeCloudflare([answer()], '2026-12-04T05:25:00Z');
    const { result, logs } = await run(['--month', '2026-10'], cf, { retentionDays: ANALYTICS_RETENTION_DAYS });
    expect(result.exitCode).toBe(2);
    expect(cf.calls).toHaveLength(0);
    expect(logs.join('\n')).toMatch(/2026-10 is older than Cloudflare's analytics keep: nothing before 2026-11-03 can be read/);
  });
});
