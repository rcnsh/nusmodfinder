#!/usr/bin/env node
// @ts-check
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeKeywordIndex } from '../src/keyword-index.js';
import { corpusDataVersion, corpusModules } from './build-vocabulary.mjs';
import { builderMain } from './builder.mjs';
import { ftsPostings } from './fts-postings.mjs';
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
export const build = async (corpus) => keywordIndexBytes(await corpusModules(corpus), corpus);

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

await builderMain(import.meta.url, {
  build, outputs: OUTPUTS, write,
  summary: (bytes) => `${bytes.length} bytes`,
});
