// @ts-check
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url));
/** @type {string} */
let dir;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'vnm-entry-'))); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

it('build-catalogue-data runs from a checkout path holding a #', () => {
  const copy = join(dir, 'a#b');
  for (const rel of ['scripts', 'src', 'data/cohort-only-prereq.json', 'package.json']) cpSync(join(REPO, rel), join(copy, rel), { recursive: true });
  const r = spawnSync(process.execPath, [join(copy, 'scripts/build-catalogue-data.mjs'), '--corpus', 'nonsense'], { encoding: 'utf8' });
  expect(r.stderr).toMatch(/^usage: /);
  expect(r.status).toBe(1);
});

it('rollover says FAILED and leaves no temp folder when it cannot tell the GitHub repo', () => {
  const tmp = join(dir, 'tmp');
  mkdirSync(tmp);
  const r = spawnSync(process.execPath, [join(REPO, 'scripts/rollover.mjs')], {
    encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: '', GIT_DIR: join(dir, 'no-repo'), TMPDIR: tmp },
  });
  expect(r.stderr).toContain('rollover: FAILED: cannot tell the GitHub repo');
  expect(r.status).toBe(1);
  expect(readdirSync(tmp)).toEqual([]);
});
