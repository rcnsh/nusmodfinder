#!/usr/bin/env node
// @ts-check
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildCardsFile, serializeCardsFile } from '../src/card-file.js';
import { assertProductionCorpus, corpusDataVersion, productionModules } from './build-vocabulary.mjs';
import { loadPinnedCorpus } from './pinned-corpus.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const OUTPUTS = Object.freeze({
  production: 'data/cards.json',
  fixture: 'test/fixtures/cards.json',
});

/**
 * @param {NormalisedModule[]} modules
 * @param {import('../src/card-file.js').CardsCorpus} corpus
 */
export async function cardsBytes(modules, corpus) {
  return serializeCardsFile(buildCardsFile(modules, { corpus, dataVersion: await corpusDataVersion(modules) }));
}

/**
 * @param {'production' | 'pinned' | 'fixture'} corpus
 */
export async function build(corpus) {
  if (corpus === 'fixture') {
    const { modules } = JSON.parse(await readFile(join(ROOT, 'test/fixtures/corpus.json'), 'utf8'));
    return cardsBytes(modules, 'fixture');
  }
  if (corpus === 'pinned') return cardsBytes((await loadPinnedCorpus()).modules, 'pinned');
  const modules = await productionModules();
  await assertProductionCorpus(modules);
  return cardsBytes(modules, 'production');
}

/** @param {NormalisedModule[]} modules */
export async function writeProductionCards(modules) {
  await writeFile(join(ROOT, OUTPUTS.production), await cardsBytes(modules, 'production'));
  return OUTPUTS.production;
}

export async function pinnedCardsPath() {
  const bytes = await build('pinned');
  const path = join(ROOT, '.data/cards/cards-pinned.json');
  if (!existsSync(path) || (await readFile(path, 'utf8')) !== bytes) {
    await mkdir(join(ROOT, '.data/cards'), { recursive: true });
    await writeFile(path, bytes);
  }
  return path;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { corpus: { type: 'string' }, check: { type: 'boolean' } } });
  const corpus = values.corpus;
  if (corpus !== 'production' && corpus !== 'fixture') {
    console.error('usage: node scripts/build-cards.mjs --corpus production|fixture [--check]');
    process.exit(1);
  }
  try {
    const bytes = await build(corpus);
    const path = join(ROOT, OUTPUTS[corpus]);
    if (values.check) {
      const have = existsSync(path) ? await readFile(path, 'utf8') : null;
      if (have !== bytes) { console.error(`${OUTPUTS[corpus]} is out of date (node scripts/build-cards.mjs --corpus ${corpus})`); process.exitCode = 1; }
      else console.log(`${OUTPUTS[corpus]} is up to date`);
    } else {
      await writeFile(path, bytes);
      const f = JSON.parse(bytes);
      console.log(`wrote ${OUTPUTS[corpus]}: ${f.count} result cards, data version ${f.dataVersion}`);
    }
  } catch (err) {
    console.error(`build-cards: ${/** @type {Error} */ (err).message}`);
    process.exitCode = 1;
  }
}
