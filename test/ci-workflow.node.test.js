// @ts-check
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PINNED_MODULE_INFO_SHA256, PINNED_RELEASE } from '../scripts/pinned-corpus.mjs';

const read = (/** @type {string} */ p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/ci.yml');
const pinnedCorpus = read('.github/actions/pinned-corpus/action.yml');
const USES_PINNED = /^ {8}uses: \.\/\.github\/actions\/pinned-corpus$/m;

/** @param {string} name */
function job(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  if (start < 0) throw new Error(`ci.yml has no job ${name}`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}
/** @param {string} text */
const jobIf = (text) => text.match(/^ {4}if: (.+)$/m)?.[1];
/** @param {string} text */
const steps = (text) => text.slice(text.indexOf('\n    steps:\n')).split(/\n {6}- /).slice(1);

const DRAFT = 'github.event.pull_request.draft != true';
const HEAVY = ['full-corpus', 'oracle', 'ui', 'rollover'];

describe('the ui CI job', () => {
  const ui = job('ui');

  it('runs in the Playwright image of the locked @playwright/test version', () => {
    const locked = JSON.parse(read('package-lock.json')).packages['node_modules/@playwright/test'].version;
    expect(ui).toMatch(new RegExp(`image: mcr\\.microsoft\\.com/playwright:v${locked.replaceAll('.', '\\.')}-noble\\n`));
  });

  it('runs each browser in shards, one job each, so no UI job is CI\'s longest', () => {
    const shards = ui.match(/^ {8}shard: \[([\d, ]+)\]$/m)?.[1].split(', ').map(Number) ?? [];
    expect(shards.length).toBeGreaterThan(1);
    expect(shards).toEqual(shards.map((_, i) => i + 1));
    expect(ui).toContain(`--shard=\${{ matrix.shard }}/${shards.length}`);
    expect(ui).toContain(`name: ui (\${{ matrix.project }} \${{ matrix.shard }}/${shards.length})`);
    expect(ui).toContain('name: ui-test-results-${{ matrix.project }}-${{ matrix.shard }}');
  });

  it('installs nothing with apt', () => {
    expect(ui).not.toMatch(/--with-deps|apt-get/);
  });
});

describe('the workflows are valid YAML', () => {
  it('no unquoted one-line run, name or if value holds ": " or " #"', () => {
    const files = [...readdirSync(new URL('../.github/workflows', import.meta.url)).map((f) => `workflows/${f}`), 'actions/pinned-corpus/action.yml'];
    const bad = files.flatMap((f) => read(`.github/${f}`).split('\n').map((line, i) => ({ line, at: `${f}:${i + 1}` })))
      .filter(({ line }) => {
        const m = line.match(/^\s*(?:- )?(?:run|name|if): (.+)$/);
        if (!m || /^['"|>]/.test(m[1])) return false;
        return /: | #/.test(m[1].replace(/\$\{\{.*?\}\}/g, ''));
      });
    expect(bad.map(({ at, line }) => `${at}: ${line.trim()}`)).toEqual([]);
  });
});

describe('every CI job always starts', () => {
  it('has no paths-ignore or paths filter on any trigger', () => {
    expect(workflow).not.toMatch(/paths-ignore|^\s+paths:/m);
  });

  it('check and eval-gate carry the draft guard and no path-based if', () => {
    for (const name of ['check', 'eval-gate']) {
      const text = job(name);
      expect(jobIf(text), name).toBe(DRAFT);
      expect(text, name).not.toMatch(/needs:/);
      for (const step of steps(text)) expect(step, `${name}: ${step.split('\n')[0]}`).not.toMatch(/needs\.changes|outputs\.(code|ui|grid)/);
    }
  });

  it('heavy jobs start whatever `changes` did, and skip only by steps', () => {
    for (const name of HEAVY) {
      const text = job(name);
      expect(jobIf(text), name).toBe(`\${{ !cancelled() && ${DRAFT} }}`);
      expect(text, name).toMatch(/^ {4}needs: changes$/m);
      const run = text.match(/^ {6}RUN: \$\{\{ needs\.changes\.outputs\.(\w+) != 'false' \}\}$/m);
      expect(run, `${name} has no RUN from a changes output`).not.toBeNull();
      const all = steps(text);
      const gated = all.filter((s) => /^\s*if: .*\benv\.RUN == 'true'/m.test(s));
      expect(gated.length, name).toBe(all.length - 1);
      expect(all.filter((s) => !gated.includes(s))[0], name).toMatch(/RUN/);
    }
  });

  it('the ui job reads the ui output and full-corpus its grid from the grid output', () => {
    expect(job('ui')).toMatch(/RUN: \$\{\{ needs\.changes\.outputs\.ui != 'false' \}\}/);
    expect(job('oracle')).toMatch(/RUN: \$\{\{ needs\.changes\.outputs\.code != 'false' \}\}/);
    expect(job('full-corpus')).toMatch(/RUN: \$\{\{ needs\.changes\.outputs\.code != 'false' \}\}/);
    expect(job('full-corpus')).toMatch(/needs\.changes\.outputs\.grid != 'false'/);
  });

  it('`changes` runs scripts/ci-changes.mjs and exports code, ui, grid and rollover', () => {
    const text = job('changes');
    expect(jobIf(text)).toBe(DRAFT);
    expect(text).toMatch(/node scripts\/ci-changes\.mjs/);
    for (const out of ['code', 'ui', 'grid', 'rollover']) expect(text).toMatch(new RegExp(`\\n {6}${out}: \\$\\{\\{ steps\\.\\w+\\.outputs\\.${out} \\}\\}`));
  });

  it('the workflow can list its own runs (actions: read)', () => {
    const permissions = workflow.slice(workflow.indexOf('\npermissions:\n'), workflow.indexOf('\nconcurrency:\n'));
    expect(permissions).toMatch(/\n {2}actions: read\n/);
    expect(permissions).toMatch(/\n {2}contents: read\n/);
  });

  it('runs on main are grouped per sha, so none cancels another; PRs cancel superseded runs', () => {
    const concurrency = workflow.slice(workflow.indexOf('\nconcurrency:\n'), workflow.indexOf('\nenv:\n'));
    const group = concurrency.match(/group: (.+)/)?.[1] ?? '';
    expect(group).toContain('github.sha');
    expect(group).toContain("github.event_name == 'pull_request'");
    expect(concurrency).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });

  it('eval-gate checks the ranking lock against the base, with a tight timeout', () => {
    const text = job('eval-gate');
    expect(text).toMatch(/npm run eval:lock -- --check/);
    const minutes = Number(text.match(/timeout-minutes: (\d+)/)?.[1]);
    expect(minutes).toBeGreaterThan(0);
    expect(minutes).toBeLessThanOrEqual(15);
  });
});

describe('the rollover job', () => {
  const rollover = job('rollover');

  it('reads the rollover output and runs the rehearsal over the pinned corpus, sha-checked', () => {
    expect(rollover).toMatch(/RUN: \$\{\{ needs\.changes\.outputs\.rollover != 'false' \}\}/);
    expect(rollover).toMatch(/run: node scripts\/rollover\.mjs\n/);
    expect(rollover).toMatch(USES_PINNED);
    expect(rollover).toMatch(/path: \.data\/emb\n/);
    const minutes = Number(rollover.match(/timeout-minutes: (\d+)/)?.[1]);
    expect(minutes).toBeGreaterThan(0);
    expect(minutes).toBeLessThanOrEqual(30);
  });

  it('holds no secret but the workflow token, and makes no remote Cloudflare call', () => {
    expect(rollover.match(/\$\{\{ secrets\.\w+ \}\}/g)).toBeNull();
    expect(rollover).not.toMatch(/--remote|wrangler deploy|npm run deploy|CLOUDFLARE_/);
  });
});

describe('the pinned-corpus action', () => {
  it('names the pinned release and checks the sha256 whether or not the cache hit', () => {
    expect(pinnedCorpus).toContain(`default: ${PINNED_RELEASE}\n`);
    expect(pinnedCorpus).toContain(`default: ${PINNED_MODULE_INFO_SHA256}\n`);
    const verify = pinnedCorpus.split(/\n {4}- /).find((s) => /sha256sum -c -/.test(s));
    expect(verify).toBeDefined();
    expect(verify).not.toMatch(/^\s*if:/m);
    expect(job('eval-gate')).toMatch(USES_PINNED);
  });
});

describe('the oracle job runs on the live year', () => {
  const oracle = job('oracle');
  const full = job('full-corpus');

  it('restores `current` from its release asset, with no pinned corpus, and the production bundle', () => {
    expect(oracle).toMatch(/npm run corpus -- restore/);
    expect(oracle).not.toMatch(/pinned-corpus/);
    expect(oracle).toMatch(/vectors\.mjs fetch --corpus production/);
    expect(oracle).not.toMatch(/fetch --corpus pinned/);
  });

  it('checks the data version and the catalogueKey against the asset before its tests', () => {
    const names = steps(oracle);
    const check = names.findIndex((s) => /npm run corpus -- check/.test(s));
    const tests = names.findIndex((s) => /--project oracle --project oracle-node/.test(s));
    expect(check).toBeGreaterThan(0);
    expect(tests).toBeGreaterThan(check);
  });

  it('runs both projects into one report, and fails unless every test passed (none skipped)', () => {
    expect(oracle).toMatch(/npx vitest run --config vitest\.full\.config\.mjs --project oracle --project oracle-node --reporter=default --reporter=json --outputFile="\$RUNNER_TEMP\/oracle\.json"/);
    expect(oracle).toMatch(/r\.numPassedTests === 0 \|\| r\.numPassedTests !== r\.numTotalTests/);
  });

  it('full-corpus keeps the pinned corpus and bundle (the eval\'s)', () => {
    expect(full).toMatch(USES_PINNED);
    expect(full).toMatch(/vectors\.mjs fetch --corpus pinned/);
  });

  it('npm run test:oracle runs both projects', () => {
    expect(JSON.parse(read('package.json')).scripts['test:oracle']).toBe('vitest run --config vitest.full.config.mjs --project oracle --project oracle-node');
  });
});
