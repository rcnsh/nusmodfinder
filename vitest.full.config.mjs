// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { pinnedCatalogueOnlyPath } from './scripts/build-catalogue-data.mjs';
import { productionCorpus } from './scripts/corpus-manifest.mjs';
import { pinnedCardsPath } from './scripts/build-cards.mjs';
import { pinnedKeywordIndexPath } from './scripts/build-keyword-index.mjs';
import { pinnedGroupsPath } from './scripts/build-groups.mjs';
import { pinnedNgUnscheduledPath } from './scripts/build-ng-unscheduled.mjs';
import { pinnedVocabularyPath } from './scripts/build-vocabulary.mjs';
import { loadPinnedCorpus, MODULE_INFO_PATH } from './scripts/pinned-corpus.mjs';
import { loadCheckedBundle, localPath, readVectorsManifest, writeShim } from './scripts/vectors-manifest.mjs';
import {
  cardsAlias,
  catalogueAliases,
  FIXTURE_BUNDLE,
  FIXTURE_CARDS,
  FIXTURE_GROUPS,
  FIXTURE_KEYWORD_INDEX,
  FIXTURE_NG_UNSCHEDULED,
  FIXTURE_VOCABULARY,
  groupsAlias,
  keywordIndexAlias,
  ngUnscheduledAlias,
  PRODUCTION_CATALOGUE_ONLY,
  vocabularyAlias,
  workerdPlugin,
} from './vitest.shared.mjs';

/** @returns {Promise<FullCorpus | null>} */
async function fullCorpus() {
  const required = process.env.FULL_CORPUS === '1';
  if (!required && !existsSync(MODULE_INFO_PATH)) return null;
  try {
    const c = await loadPinnedCorpus();
    return asFullCorpus({ ...c, moduleInfoSha256: c.moduleInfoSha256 });
  } catch (err) {
    if (required) throw err;
    console.warn(`full corpus unavailable, test/full will skip: ${/** @type {Error} */ (err).message}`);
    return null;
  }
}

/**
 * @param {{ acadYear: string, moduleInfoSha256: string, records: any[], modules: NormalisedModule[], skipped: { code: string, why: string }[],
 *   ng: FullCorpus['ng'] }} c
 * @returns {FullCorpus}
 */
function asFullCorpus(c) {
  const names = (/** @type {'department' | 'faculty'} */ k) => [...new Set(c.records.map((r) => r[k]).filter((v) => typeof v === 'string'))].sort();
  return {
    acadYear: c.acadYear,
    moduleInfoSha256: c.moduleInfoSha256,
    recordCount: c.records.length,
    offeredCodes: c.records.filter((r) => (r.semesterData ?? []).length > 0).map((r) => String(r.moduleCode)),
    modules: c.modules,
    skipped: c.skipped,
    ng: c.ng,
    departments: names('department'),
    faculties: names('faculty'),
  };
}

/** @returns {Promise<{ corpus: FullCorpus, bundle: string } | null>} */
async function productionData() {
  const required = process.env.PRODUCTION_CORPUS === '1';
  try {
    const c = await productionCorpus();
    const entry = (await readVectorsManifest()).bundles.production;
    if (!entry) throw new Error('data/vectors.json records no production bundle');
    const path = localPath(entry);
    if (!existsSync(path)) throw new Error(`no production bundle at ${path}: node scripts/vectors.mjs fetch --corpus production`);
    await loadCheckedBundle(entry, path);
    const ngJson = JSON.parse(readFileSync(new URL(`./data/ng-courses-${c.acadYear}.json`, import.meta.url), 'utf8'));
    return {
      corpus: asFullCorpus({ ...c, moduleInfoSha256: c.entry.sha256, ng: { updatedAsAt: ngJson.updatedAsAt ?? null, semesters: ngJson.semesters ?? {} } }),
      bundle: await writeShim(path),
    };
  } catch (err) {
    if (required) throw err;
    return null;
  }
}

/** @returns {Promise<{ alias: string, corpus: 'pinned' | 'fixture' }>} */
async function fullBundle() {
  const required = process.env.FULL_CORPUS === '1';
  try {
    const entry = (await readVectorsManifest()).bundles.pinned;
    if (!entry) throw new Error('data/vectors.json records no pinned bundle');
    const path = localPath(entry);
    if (!existsSync(path)) throw new Error(`no pinned bundle at ${path}: node scripts/vectors.mjs fetch --corpus pinned`);
    await loadCheckedBundle(entry, path);
    return { alias: await writeShim(path), corpus: 'pinned' };
  } catch (err) {
    if (required) throw err;
    return { alias: FIXTURE_BUNDLE, corpus: 'fixture' };
  }
}

async function loadCorpora() {
  const full = await fullBundle();
  const fullCorpusData = await fullCorpus();
  const fullVocabulary = fullCorpusData ? await pinnedVocabularyPath() : FIXTURE_VOCABULARY;
  const fullGroups = fullCorpusData ? await pinnedGroupsPath() : FIXTURE_GROUPS;
  const fullCards = fullCorpusData ? await pinnedCardsPath() : FIXTURE_CARDS;
  const fullKeywordIndex = fullCorpusData ? await pinnedKeywordIndexPath() : FIXTURE_KEYWORD_INDEX;
  const fullNgUnscheduled = fullCorpusData ? await pinnedNgUnscheduledPath() : FIXTURE_NG_UNSCHEDULED;
  const fullCatalogueOnly = fullCorpusData ? await pinnedCatalogueOnlyPath() : PRODUCTION_CATALOGUE_ONLY;
  const production = await productionData();
  return { full, fullCorpusData, fullVocabulary, fullGroups, fullCards, fullKeywordIndex, fullNgUnscheduled, fullCatalogueOnly, production };
}

/** @returns {ReturnType<typeof loadCorpora>} */
function corporaOncePerProcess() {
  const kept = /** @type {{ nmfCorpora?: ReturnType<typeof loadCorpora> }} */ (globalThis);
  return (kept.nmfCorpora ??= loadCorpora());
}

export default defineConfig(async () => {
  const workerd = await workerdPlugin();
  const { full, fullCorpusData, fullVocabulary, fullGroups, fullCards, fullKeywordIndex, fullNgUnscheduled, fullCatalogueOnly, production } = await corporaOncePerProcess();
  const prod = (/** @type {string} */ rel) => fileURLToPath(new URL(rel, import.meta.url));
  const productionBundle = /** @type {'production' | 'fixture'} */ (production ? 'production' : 'fixture');
  return {
    test: {
      projects: [
        {
          plugins: [workerd()],
          resolve: { alias: [{ find: 'vectors-bundle', replacement: full.alias }, vocabularyAlias(fullVocabulary), groupsAlias(fullGroups), cardsAlias(fullCards), keywordIndexAlias(fullKeywordIndex), ngUnscheduledAlias(fullNgUnscheduled), ...catalogueAliases('pinned', fullCatalogueOnly)] },
          test: {
            name: 'full',
            include: ['test/full/**/!(*.node).test.js'],
            provide: { corpus: fullCorpusData, vectorsBundle: full.corpus, lexicalGrid: /** @type {'sample' | 'full'} */ (process.env.LEXICAL_GRID === 'sample' ? 'sample' : 'full') },
          },
        },
        {
          test: {
            name: 'full-node',
            environment: 'node',
            include: ['test/full/**/*.node.test.js'],
            env: { VNM_RUNS_DIR: join(tmpdir(), 'vnm-test-runs') },
          },
        },
        {
          plugins: [workerd()],
          resolve: {
            alias: [
              { find: 'vectors-bundle', replacement: production?.bundle ?? FIXTURE_BUNDLE },
              vocabularyAlias(production ? prod('./data/vocabulary.json') : FIXTURE_VOCABULARY),
              groupsAlias(production ? prod('./data/groups.json') : FIXTURE_GROUPS),
              cardsAlias(production ? prod('./data/cards.json') : FIXTURE_CARDS),
              keywordIndexAlias(production ? prod('./data/keyword-index.js') : FIXTURE_KEYWORD_INDEX),
              ngUnscheduledAlias(production ? prod('./data/ng-unscheduled.json') : FIXTURE_NG_UNSCHEDULED),
              ...catalogueAliases('production', PRODUCTION_CATALOGUE_ONLY),
            ],
          },
          test: {
            name: 'oracle',
            include: ['test/oracle/**/!(*.node).test.js'],
            provide: { corpus: production?.corpus ?? null, vectorsBundle: productionBundle },
          },
        },
        {
          test: {
            name: 'oracle-node',
            environment: 'node',
            include: ['test/oracle/**/*.node.test.js'],
            provide: { corpus: production?.corpus ?? null, vectorsBundle: productionBundle },
          },
        },
      ],
    },
  };
});
