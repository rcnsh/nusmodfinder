#!/usr/bin/env node
// @ts-check
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { encodeKeywordIndex } from '../src/keyword-index.js';
import { assertProductionCorpus, corpusDataVersion, productionModules } from './build-vocabulary.mjs';
import { ftsPostings } from './fts-postings.mjs';
import { loadPinnedCorpus } from './pinned-corpus.mjs';
import { writeShim } from './vectors-manifest.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const OUTPUTS = Object.freeze({
  production: 'data/keyword-index.bin',
  fixture: 'test/fixtures/keyword-index.bin',
});

/**
 * @param {NormalisedModule[]} modules
 * @param {import('../src/keyword-index.js').KeywordIndexCorpus} corpus
 */
async function keywordIndexBytes(modules, corpus) {
  const sorted = [...modules].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return encodeKeywordIndex({ corpus, dataVersion: await corpusDataVersion(modules), ...ftsPostings(sorted) });
}

/** @param {'production' | 'pinned' | 'fixture'} corpus */
export async function build(corpus) {
  if (corpus === 'fixture') return keywordIndexBytes(JSON.parse(await readFile(join(ROOT, 'test/fixtures/corpus.json'), 'utf8')).modules, 'fixture');
  if (corpus === 'pinned') return keywordIndexBytes((await loadPinnedCorpus()).modules, 'pinned');
  const modules = await productionModules();
  await assertProductionCorpus(modules);
  return keywordIndexBytes(modules, 'production');
}

/** @param {string} path @param {Uint8Array} bytes */
async function write(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  return writeShim(path);
}

/** @param {NormalisedModule[]} modules */
export async function writeProductionKeywordIndex(modules) {
  await write(join(ROOT, OUTPUTS.production), await keywordIndexBytes(modules, 'production'));
  return OUTPUTS.production;
}

export const pinnedKeywordIndexPath = async () => write(join(ROOT, '.data/keywords/keyword-index-pinned.bin'), await build('pinned'));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { corpus: { type: 'string' }, check: { type: 'boolean' } } });
  const corpus = values.corpus;
  if (corpus !== 'production' && corpus !== 'fixture') {
    console.error('usage: node scripts/build-keyword-index.mjs --corpus production|fixture [--check]');
    process.exit(1);
  }
  try {
    const bytes = await build(corpus);
    const path = join(ROOT, OUTPUTS[corpus]);
    if (values.check) {
      const fresh = existsSync(path) && Buffer.compare(await readFile(path), bytes) === 0;
      if (!fresh) { console.error(`${OUTPUTS[corpus]} is out of date (node scripts/build-keyword-index.mjs --corpus ${corpus})`); process.exitCode = 1; }
      else console.log(`${OUTPUTS[corpus]} is up to date`);
    } else {
      await write(path, bytes);
      console.log(`wrote ${OUTPUTS[corpus]}: ${bytes.length} bytes`);
    }
  } catch (err) {
    console.error(`build-keyword-index: ${/** @type {Error} */ (err).message}`);
    process.exitCode = 1;
  }
}
