// @ts-check
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKey, readKey, updateManifest, writeEncryptedJson } from '../../eval/lib/crypto.mjs';
import { ledgerRows } from '../../eval/lib/ledger.mjs';
import { REPO } from '../../eval/lib/sets.mjs';
import { copy, derived, runFile } from './derived.node.mjs';
import { archiveTree, rankerAt, SHIPPED_PIN, TEST_SET_PIN } from './pins.node.mjs';

/** @typedef {import('./derived.node.mjs').Derived} Derived */

const CLI = join(REPO, 'eval', 'cli.mjs');

/** @type {string} */
let tmp;
/** @type {string} */
let keyFile;
/** @type {Buffer} */
let key;
let v0Tree = '';

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'vnm-gate-rules-'));
  keyFile = await generateKey(join(tmp, 'throwaway.key'));
  key = await readKey(keyFile);
  v0Tree = await archiveTree(TEST_SET_PIN.sha);
  holdoutTree = await archiveTree(SHIPPED_PIN.sha);
});
afterAll(async () => { await rm(tmp, { recursive: true, force: true }); });

const pinnedRanker = () => rankerAt(TEST_SET_PIN, v0Tree);
let holdoutTree = '';
const holdoutRanker = () => rankerAt(SHIPPED_PIN, holdoutTree);
const candRanker = () => ({ ref: 'WORKTREE', sha: 'c'.repeat(40), dirty: false, treeHash: 'd'.repeat(64), runner: { sha: 'c'.repeat(40), dirty: false } });

const smallLoss = (/** @type {Derived} */ d) => {
  const c = copy(d.ranked);
  const id = d.answerable[0];
  [c[id][4], c[id][5]] = [c[id][5], c[id][4]];
  return c;
};
const bigLoss = (/** @type {Derived} */ d) => {
  const c = copy(d.ranked);
  for (const id of d.answerable.slice(0, 2)) c[id] = [...c[id].slice(2), c[id][0], c[id][1]];
  return c;
};

/** @param {string[]} args */
function cli(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: 'utf8', env: { ...process.env, VNM_HOLDOUT_KEY_FILE: keyFile, FORCE_COLOR: '0' } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
/** @param {string} path */
const rowsOf = async (path) => (existsSync(path) ? ledgerRows(await readFile(path, 'utf8')) : []);

/**
 * @param {string} name
 * @param {(d: Derived) => Record<string, string[]>} cand
 * @param {{ prep?: (d: Derived) => void, candStatus?: (d: Derived) => Record<string, number> }} [options]
 */
async function devSet(name, cand, options = {}) {
  const dir = join(tmp, name);
  await mkdir(dir, { recursive: true });
  const d = derived();
  options.prep?.(d);
  await writeFile(join(dir, 'queries.json'), JSON.stringify({ ...d.querySet, set: 'fixture' }));
  await writeFile(join(dir, 'qrels.json'), JSON.stringify({ ...d.qrels, set: 'fixture' }));
  await writeFile(join(dir, 'base.json'), JSON.stringify(runFile(d.querySet, 'base', 'fixture', pinnedRanker(), copy(d.ranked))));
  await writeFile(join(dir, 'cand.json'), JSON.stringify(runFile(d.querySet, 'cand', 'fixture', candRanker(), cand(d), { status: options.candStatus?.(d) })));
  const report = (/** @type {string[]} */ extra = []) => cli(['report', '--set', 'fixture', '--set-dir', dir, '--run', join(dir, 'cand.json'), '--baseline', join(dir, 'base.json'), ...extra]);
  return { dir, d, report };
}

describe('dev reports list unscored queries by id', () => {
  it('names each unscored id once, and counts the tagged query with a grade-2 document as answerable', async () => {
    const { d, report } = await devSet('dev-unscored', (x) => copy(x.ranked));
    const r = report();
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^answerable \(primary\) n\s+13\s+13$/m);
    expect(r.stdout).toMatch(/^no-answer n\s+3\s+3$/m);
    expect(r.stdout).toMatch(/^unscored n\s+4\s+4$/m);
    expect(r.stdout).toContain(`\nunscored (untagged, no grade-≥1 document; in neither set): ${d.unscored.length}: ${d.unscored.join(', ')}\n`);
  });
});

describe('change kind no-loss (dev only)', () => {
  it('passes an unchanged candidate, which the general rule fails', async () => {
    const { report } = await devSet('noloss-same', (x) => copy(x.ranked));
    expect(report().stdout).toMatch(/^gate \(dev\): FAIL · rule general$/m);
    const r = report(['--change-kind', 'no-loss']);
    expect(r.stderr).toBe('');
    expect(r.stdout).toMatch(/^gate \(dev\): PASS · rule no-loss$/m);
    expect(r.stdout).toMatch(/^ {2}\[pass\] ΔnDCG@10 >= 0 \(no-loss\) — ΔnDCG@10 0\.0000 over 13 primary answerable queries$/m);
  });

  it('fails any loss; --exempt leaves the named dev ids out and prints each with its Δ', async () => {
    const { dir, d, report } = await devSet('noloss-exempt', smallLoss);
    expect(report(['--change-kind', 'no-loss']).stdout).toMatch(/^gate \(dev\): FAIL · rule no-loss$/m);
    const exempt = join(dir, 'exempt.json');
    await writeFile(exempt, JSON.stringify([d.answerable[0], d.unscored[0]]));
    const r = report(['--change-kind', 'no-loss', '--exempt', exempt]);
    expect(r.stderr).toBe('');
    expect(r.stdout).toMatch(/^gate \(dev\): PASS · rule no-loss$/m);
    expect(r.stdout).toMatch(/over 12 primary answerable queries, 2 exempt left out$/m);
    expect(r.stdout).toMatch(new RegExp(`^exempt from no-loss \\(dev only\\): 2\\n {2}${d.answerable[0]}  ΔnDCG@10 -0\\.\\d{3}\\n {2}${d.unscored[0]}  ΔnDCG@10 — \\(not primary answerable\\)$`, 'm'));
  });

  it('--exempt leaves ids out of the no-loss ΔnDCG only: an exempt id that errors and loses its exact-code hit still fails', async () => {
    const { dir, d, report } = await devSet('noloss-exempt-checks', (x) => copy(x.ranked), {
      prep: (x) => { x.querySet.queries[0].shapes = ['topical', 'code-exact']; },
      candStatus: (x) => ({ [x.answerable[0]]: 500 }),
    });
    await writeFile(join(dir, 'ex.json'), JSON.stringify([d.answerable[0]]));
    const r = report(['--change-kind', 'no-loss', '--exempt', join(dir, 'ex.json')]);
    expect(r.stderr).toBe('');
    expect(r.stdout).toMatch(/^gate \(dev\): FAIL · rule no-loss$/m);
    expect(r.stdout).toMatch(/^ {2}\[FAIL\] no new errors — non-200 responses: baseline 0, candidate 1$/m);
    expect(r.stdout).toMatch(/^ {2}\[FAIL\] no exact-code regression — 1 exact-code queries lost their rank-1 hit$/m);
    expect(r.stdout).toMatch(new RegExp(`^ {2}\\[pass\\] sufficient queries \\(>= 10 answerable\\) — ${d.primary.length} primary answerable queries$`, 'm'));
    expect(r.stdout).toMatch(new RegExp(`^ {2}\\[pass\\] ΔnDCG@10 >= 0 \\(no-loss\\) — ΔnDCG@10 0\\.0000 over ${d.primary.length - 1} primary answerable queries, 1 exempt left out$`, 'm'));
  });

  it('takes an { ids } object as well, and refuses an id the set does not have', async () => {
    const { dir, d, report } = await devSet('noloss-ids', smallLoss);
    await writeFile(join(dir, 'ok.json'), JSON.stringify({ rule: 'constraint-exempt', ids: [d.answerable[0]] }));
    expect(report(['--change-kind', 'no-loss', '--exempt', join(dir, 'ok.json')]).stdout).toMatch(/^gate \(dev\): PASS · rule no-loss$/m);
    await writeFile(join(dir, 'bad.json'), JSON.stringify(['d-999']));
    const bad = report(['--change-kind', 'no-loss', '--exempt', join(dir, 'bad.json')]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toMatch(/^eval: --exempt .*bad\.json names 1 id the fixture set does not have: d-999/);
    await writeFile(join(dir, 'shape.json'), JSON.stringify({ queries: [] }));
    expect(report(['--change-kind', 'no-loss', '--exempt', join(dir, 'shape.json')]).stderr).toMatch(/--exempt .* must hold a JSON array of query ids/);
  });

  it('--exempt needs --change-kind no-loss', async () => {
    const { dir, d, report } = await devSet('exempt-kind', smallLoss);
    await writeFile(join(dir, 'ex.json'), JSON.stringify([d.answerable[0]]));
    for (const kind of ['general', 'answerable-floor', 'cutoff']) {
      const r = report(['--change-kind', kind, '--exempt', join(dir, 'ex.json')]);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/--exempt is for --change-kind no-loss only/);
    }
  });
});

describe('change kind answerable-floor (dev only)', () => {
  it('passes a loss within 0.01 and fails a larger one', async () => {
    const small = await devSet('floor-small', smallLoss);
    const ok = small.report(['--change-kind', 'answerable-floor']);
    expect(ok.stderr).toBe('');
    expect(ok.stdout).toMatch(/^gate \(dev\): PASS · rule answerable-floor$/m);
    expect(ok.stdout).toMatch(/^ {2}\[pass\] answerable ΔnDCG@10 >= -0\.01 — ΔnDCG@10 -0\.0\d{3} over 13 primary answerable queries$/m);
    const big = await devSet('floor-big', bigLoss);
    expect(big.report(['--change-kind', 'answerable-floor']).stdout).toMatch(/^gate \(dev\): FAIL · rule answerable-floor$/m);
  });
});

/**
 * @param {string} name
 * @param {(d: Derived) => Record<string, string[]>} cand
 */
async function encSet(name, cand) {
  const dir = join(tmp, name);
  const d = derived();
  await writeEncryptedJson(join(dir, 'queries.json.enc'), { ...d.querySet, set: 'selftest' }, key, 'selftest');
  await writeEncryptedJson(join(dir, 'qrels.json.enc'), { ...d.qrels, set: 'selftest' }, key, 'selftest');
  await writeEncryptedJson(join(dir, 'runs', 'run-base.json.enc'), runFile(d.querySet, 'base', 'selftest', holdoutRanker(), copy(d.ranked)), key, 'selftest');
  await writeEncryptedJson(join(dir, 'runs', 'run-cand.json.enc'), runFile(d.querySet, 'cand', 'selftest', candRanker(), cand(d)), key, 'selftest');
  await updateManifest(dir);
  return { dir, d };
}

describe('the self-test set (holdout rules, its own ledger)', () => {
  /** @param {string} dir @param {string[]} [extra] */
  const report = (dir, extra = []) => cli(['report', '--set', 'selftest', '--set-dir', dir, '--run', 'cand', '--baseline', 'base', ...extra]);

  it('a verdict gives the unscored count and no id', async () => {
    const { dir, d } = await encSet('enc-unscored', (x) => copy(x.ranked));
    const r = report(dir);
    expect(r.stderr).toBe('');
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^holdout verdict: PASS · rule general · /);
    expect(lines[3]).toBe('unscored queries: 4 (untagged, no grade-≥1 document; in neither set)');
    for (const id of [...d.unscored, ...d.tagged, ...d.answerable]) expect(r.stdout).not.toContain(id);
  });

  it.each([['no-loss'], ['answerable-floor']])('refuses --change-kind %s before any look', async (kind) => {
    const { dir } = await encSet(`enc-${kind}`, (x) => copy(x.ranked));
    const r = report(dir, ['--change-kind', kind]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(new RegExp(`^eval: --change-kind ${kind} is a dev screen only`));
    expect(await rowsOf(join(dir, 'ledger.md'))).toHaveLength(0);
  });

  it('refuses --exempt before any look', async () => {
    const { dir } = await encSet('enc-exempt', (x) => copy(x.ranked));
    await writeFile(join(tmp, 'enc-exempt.json'), '[]');
    const r = report(dir, ['--change-kind', 'no-loss', '--exempt', join(tmp, 'enc-exempt.json')]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/--exempt is dev only/);
    expect(await rowsOf(join(dir, 'ledger.md'))).toHaveLength(0);
  });
});
