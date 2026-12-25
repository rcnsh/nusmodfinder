// @ts-check
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { cp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { LEDGER_HEADER } from '../../eval/lib/ledger.mjs';
import { REPO } from '../../eval/lib/sets.mjs';

const LEDGER = 'eval/holdout-ledger.md';

/** @param {string} clone */
export async function overlayClone(clone) {
  for (const args of [['clone', '--quiet', '--shared', '--no-checkout', REPO, clone], ['-C', clone, 'checkout', '--quiet', 'HEAD']]) {
    const r = spawnSync('git', args, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`making the test clone failed: ${r.stderr}`);
  }
  for (const p of ['eval/cli.mjs', 'eval/count.mjs', 'eval/lib', 'eval/groups.json', 'scripts']) {
    await rm(join(clone, p), { recursive: true, force: true });
    await cp(join(REPO, p), join(clone, p), { recursive: true });
  }
}

/** @param {string} clone */
export function emptyCloneLedger(clone) {
  resetCloneLedger(clone);
  const steps = [
    ['add', '--', LEDGER],
    ['commit', '--quiet', '--no-verify', '--allow-empty', '-m', 'test: empty ledger'],
    ['update-ref', 'refs/remotes/origin/main', 'HEAD'],
  ];
  for (const args of steps) {
    const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: clone, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} in the test clone failed: ${r.stderr}`);
  }
}

/** @param {string} clone */
export function resetCloneLedger(clone) {
  writeFileSync(join(clone, LEDGER), LEDGER_HEADER);
}
