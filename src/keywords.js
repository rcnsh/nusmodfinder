// @ts-check
import indexBytes from 'keyword-index-data';
import { cards } from './cards.js';
import { denseBundle } from './dense.js';
import { keywordSearch, parseKeywordIndex } from './keyword-index.js';

/** @type {import('./keyword-index.js').KeywordIndex | null} */
let parsed = null;

export const keywordIndex = () => (parsed ??= parseKeywordIndex(indexBytes));

export function keywordIndexUsable() {
  try {
    const version = cards().dataVersion;
    return keywordIndex().header.dataVersion === version && denseBundle().header.dataVersion === version;
  } catch (err) {
    console.warn(`keyword index unavailable, reading D1: ${/** @type {any} */ (err)?.message ?? err}`);
    return false;
  }
}

/**
 * @param {string} query
 * @param {import('./vector-bundle.js').Constraints} constraints
 * @param {number} limit
 * @param {import('./fts-query.js').FtsTerms} [terms]
 */
export const searchKeywords = (query, constraints, limit, terms) => keywordSearch(keywordIndex(), denseBundle(), query, constraints, limit, terms);
