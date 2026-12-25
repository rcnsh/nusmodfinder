// @ts-check
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * @param {string} rel
 * @param {string} text
 */
export async function writeIfChanged(rel, text) {
  const path = join(ROOT, rel);
  if (!existsSync(path) || (await readFile(path, 'utf8')) !== text) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  return path;
}

/**
 * @template {string | Uint8Array} B
 * @param {string} moduleUrl
 * @param {{
 *   build: (corpus: 'production' | 'fixture') => Promise<B>, outputs: Readonly<Record<'production' | 'fixture', string>>,
 *   summary: (bytes: B) => string, write?: (path: string, bytes: B) => Promise<unknown>,
 * }} o
 */
export async function builderMain(moduleUrl, { build, outputs, summary, write = writeFile }) {
  if (!process.argv[1] || moduleUrl !== pathToFileURL(process.argv[1]).href) return;
  const script = basename(fileURLToPath(moduleUrl));
  const { values: { corpus, check } } = parseArgs({ options: { corpus: { type: 'string' }, check: { type: 'boolean' } } });
  if (corpus !== 'production' && corpus !== 'fixture') {
    console.error(`usage: node scripts/${script} --corpus production|fixture [--check]`);
    process.exit(1);
  }
  try {
    const bytes = await build(corpus);
    const rel = outputs[corpus];
    const path = join(ROOT, rel);
    if (!check) {
      await write(path, bytes);
      console.log(`wrote ${rel}: ${summary(bytes)}`);
    } else if (existsSync(path) && (await readFile(path)).equals(Buffer.from(bytes))) {
      console.log(`${rel} is up to date`);
    } else {
      console.error(`${rel} is out of date (node scripts/${script} --corpus ${corpus})`);
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`${basename(script, '.mjs')}: ${/** @type {Error} */ (err).message}`);
    process.exitCode = 1;
  }
}
