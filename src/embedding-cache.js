// @ts-check
import { withTimeout } from './upstream.js';

const CACHE_NAME = 'query-embeddings';
const READ_TIMEOUT_MS = 50;

/**
 * @typedef {{ q: string, ignore: string[] }} EmbeddedQuery
 * @typedef {{ get: (texts: string[]) => Promise<number[][] | null>, put: (texts: string[], vectors: number[][]) => void }} EmbeddingCache
 */

/**
 * @param {string} origin
 * @param {string} model
 * @param {EmbeddedQuery} query
 */
const cacheKey = (origin, model, { q, ignore }) =>
  new Request(`${origin}/query-embedding?${new URLSearchParams({ model, q, ignore: ignore.join(',') })}`);

/**
 * @param {string} origin
 * @param {string} model
 * @param {EmbeddedQuery} query
 */
export const forgetEmbedding = async (origin, model, query) => (await caches.open(CACHE_NAME)).delete(cacheKey(origin, model, query));

/**
 * @param {{ origin: string, model: string, query: EmbeddedQuery, ttlSeconds: number, ctx: ExecutionContext }} o
 * @returns {EmbeddingCache}
 */
export function embeddingCache({ origin, model, query, ttlSeconds, ctx }) {
  const key = cacheKey(origin, model, query);
  const opened = caches.open(CACHE_NAME);
  const found = opened.then((cache) => cache.match(key))
    .then((hit) => (hit ? /** @type {Promise<{ texts: string[], vectors: number[][] }>} */ (hit.json()) : null))
    .catch(() => null);
  return {
    async get(texts) {
      const hit = await withTimeout('embedding cache', READ_TIMEOUT_MS, () => found).catch(() => null);
      return hit && hit.texts.length === texts.length && hit.texts.every((t, i) => t === texts[i]) ? hit.vectors : null;
    },
    put(texts, vectors) {
      const response = new Response(JSON.stringify({ texts, vectors }), {
        headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttlSeconds}` },
      });
      ctx.waitUntil(opened.then((cache) => cache.put(key, response)).catch((err) => {
        console.warn(`embedding cache write failed: ${err?.message ?? err}`);
      }));
    },
  };
}
