#!/usr/bin/env node
// @ts-check
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataVersion, rowHash } from '../src/rowhash.js';
import { queryTokens } from '../src/fts-query.js';
import { ftsTerm } from '../src/porter.js';
import { buildVocabulary, serializeVocabulary } from '../src/vocabulary.js';
import { builderMain, writeIfChanged } from './builder.mjs';
import { productionCorpus } from './corpus-manifest.mjs';
import { loadPinnedCorpus } from './pinned-corpus.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const OUTPUTS = Object.freeze({
  production: 'data/vocabulary.json',
  fixture: 'test/fixtures/vocabulary.json',
});

/** @param {NormalisedModule[]} modules */
export async function corpusDataVersion(modules) {
  return dataVersion(await Promise.all(modules.map(async (m) => ({ code: m.code, rowHash: await rowHash(m) }))));
}

/**
 * @param {NormalisedModule[]} modules
 * @param {import('../src/vocabulary.js').VocabularyCorpus} corpus
 */
export async function vocabularyBytes(modules, corpus) {
  return serializeVocabulary(buildVocabulary(modules, { corpus, dataVersion: await corpusDataVersion(modules) }));
}

/** @param {import('../src/intents.js').ConstraintPhrasesFile} phrases */
export function phraseWords(phrases) {
  const all = [phrases.exam, phrases.su, phrases.hoursBelow, phrases.prereq].flat();
  return [...new Set(all.flatMap((p) => queryTokens(p.replace(/\bN\b/g, ' '))))];
}

/**
 * @param {import('../src/vocabulary.js').VocabularyFile} file
 * @param {string[]} words
 * @returns {import('../src/vocabulary.js').VocabularyFile}
 */
export function withPhraseWords(file, words) {
  const terms = file.terms === '' ? [] : file.terms.split('\n');
  const have = new Set(terms);
  const added = [...new Set(words)].filter((w) => !have.has(w));
  if (added.length === 0) return file;
  const df = new Map(terms.map((t, i) => [t, file.df[i]]));
  for (const w of added) df.set(w, 1);
  const sorted = [...df.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const stems = [...new Set(sorted.map(ftsTerm))].filter((x) => x !== '').sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    ...file,
    rule: `${file.rule}; plus the words of data/constraint-phrases.json no document contains, each at df 1`,
    count: sorted.length, terms: sorted.join('\n'), df: sorted.map((t) => /** @type {number} */ (df.get(t))), stems: stems.join('\n'),
  };
}

export async function productionModules() {
  return (await productionCorpus()).modules;
}

/** @param {NormalisedModule[]} modules */
export async function assertProductionCorpus(modules) {
  const entry = JSON.parse(await readFile(join(ROOT, 'data/vectors.json'), 'utf8')).bundles.production;
  if (!entry) throw new Error('data/vectors.json has no production bundle to version the vocabulary with');
  const dv = await corpusDataVersion(modules);
  if (modules.length !== entry.count || dv !== entry.dataVersion) {
    throw new Error(`the production corpus here has ${modules.length} rows, data version ${dv}; the production bundle has `
      + `${entry.count}, ${entry.dataVersion}. Build the vocabulary from the corpus the bundle was built from.`);
  }
}

/**
 * @param {'production' | 'pinned' | 'fixture'} corpus
 * @returns {Promise<NormalisedModule[]>}
 */
export async function corpusModules(corpus) {
  if (corpus === 'fixture') return JSON.parse(await readFile(join(ROOT, 'test/fixtures/corpus.json'), 'utf8')).modules;
  if (corpus === 'pinned') return (await loadPinnedCorpus()).modules;
  const modules = await productionModules();
  await assertProductionCorpus(modules);
  return modules;
}

/** @param {'production' | 'pinned' | 'fixture'} corpus */
export async function build(corpus) {
  const modules = await corpusModules(corpus);
  if (corpus !== 'fixture') return vocabularyBytes(modules, corpus);
  const phrases = JSON.parse(await readFile(join(ROOT, 'data/constraint-phrases.json'), 'utf8'));
  const file = buildVocabulary(modules, { corpus, dataVersion: await corpusDataVersion(modules) });
  return serializeVocabulary(withPhraseWords(file, phraseWords(phrases)));
}

/** @param {NormalisedModule[]} modules */
export async function writeProductionVocabulary(modules) {
  await writeFile(join(ROOT, OUTPUTS.production), await vocabularyBytes(modules, 'production'));
  return OUTPUTS.production;
}

export const pinnedVocabularyPath = async () => writeIfChanged('.data/vocabulary/vocabulary-pinned.json', await build('pinned'));

await builderMain(import.meta.url, {
  build, outputs: OUTPUTS,
  summary: (bytes) => {
    const v = JSON.parse(bytes);
    return `${v.count} terms, ${v.documents} documents, data version ${v.dataVersion}, ${Buffer.byteLength(bytes)} B`;
  },
});
