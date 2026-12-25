// @ts-check
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { fileURLToPath } from 'node:url';

export const FIXTURE_BUNDLE = fileURLToPath(new URL('./test/fixtures/vectors.js', import.meta.url));

export const FIXTURE_VOCABULARY = fileURLToPath(new URL('./test/fixtures/vocabulary.json', import.meta.url));

/** @param {string} path */
export const vocabularyAlias = (path) => ({ find: 'vocabulary-data', replacement: path });
export const FIXTURE_GROUPS = fileURLToPath(new URL('./test/fixtures/groups.json', import.meta.url));
/** @param {string} path */
export const groupsAlias = (path) => ({ find: 'groups-data', replacement: path });
export const FIXTURE_CARDS = fileURLToPath(new URL('./test/fixtures/cards.json', import.meta.url));
/** @param {string} path */
export const cardsAlias = (path) => ({ find: 'cards-data', replacement: path });
export const FIXTURE_KEYWORD_INDEX = fileURLToPath(new URL('./test/fixtures/keyword-index.js', import.meta.url));
/** @param {string} path */
export const keywordIndexAlias = (path) => ({ find: 'keyword-index-data', replacement: path });
export const FIXTURE_NG_UNSCHEDULED = fileURLToPath(new URL('./test/fixtures/ng-unscheduled.json', import.meta.url));
/** @param {string} path */
export const ngUnscheduledAlias = (path) => ({ find: 'ng-unscheduled-data', replacement: path });
/**
 * @param {'pinned' | 'production'} corpus
 * @param {string} [catalogueOnly]
 */
export const catalogueAliases = (corpus, catalogueOnly) => {
  const dir = corpus === 'pinned' ? './data/pinned/' : './data/';
  return [
    { find: 'catalogue-codes-data', replacement: fileURLToPath(new URL(`${dir}catalogue-codes.json`, import.meta.url)) },
    { find: 'prefixes-data', replacement: fileURLToPath(new URL(`${dir}prefixes.json`, import.meta.url)) },
    ...(catalogueOnly ? [{ find: 'catalogue-only-data', replacement: catalogueOnly }] : []),
  ];
};
export const PRODUCTION_CATALOGUE_ONLY = fileURLToPath(new URL('./data/catalogue-only.json', import.meta.url));

export async function workerdPlugin() {
  const migrations = await readD1Migrations('./migrations');
  return () => cloudflareTest({
    wrangler: { configPath: './test/wrangler.test.jsonc' },
    remoteBindings: false,
    miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
  });
}
