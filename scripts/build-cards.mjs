#!/usr/bin/env node
// @ts-check
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCardsFile, serializeCardsFile } from '../src/card-file.js';
import { corpusDataVersion, corpusModules } from './build-vocabulary.mjs';
import { builderMain, writeIfChanged } from './builder.mjs';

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

/** @param {'production' | 'pinned' | 'fixture'} corpus */
export const build = async (corpus) => cardsBytes(await corpusModules(corpus), corpus);

/** @param {NormalisedModule[]} modules */
export async function writeProductionCards(modules) {
  await writeFile(join(ROOT, OUTPUTS.production), await cardsBytes(modules, 'production'));
  return OUTPUTS.production;
}

export const pinnedCardsPath = async () => writeIfChanged('.data/cards/cards-pinned.json', await build('pinned'));

await builderMain(import.meta.url, {
  build, outputs: OUTPUTS,
  summary: (bytes) => {
    const f = JSON.parse(bytes);
    return `${f.count} result cards, data version ${f.dataVersion}`;
  },
});
