// @ts-check
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const BUNDLED_CATALOGUE_PATH = fileURLToPath(new URL('../data/catalogue-codes.json', import.meta.url));

/**
 * @typedef {{ codes: string[] }} BundledCatalogue
 */

/**
 * @param {string} [path]
 * @returns {Promise<BundledCatalogue & { path: string, source?: { release?: string, acadYear?: string, moduleInfoSha256?: string } }>}
 */
export async function readBundledCatalogue(path = BUNDLED_CATALOGUE_PATH) {
  const file = JSON.parse(await readFile(path, 'utf8'));
  if (!Array.isArray(file.codes)) throw new Error(`${path} holds no codes array`);
  return { path, codes: file.codes, source: file.source };
}
