// @ts-check
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { base64ToF32, cosine, embeddingKey, MODEL, queryTextForms } from '../../eval/lib/embeddings.mjs';
import { REPO } from '../../eval/lib/sets.mjs';
import { ALLOWED_DEV, GIBBERISH_PATH, SUITE_EMBEDDINGS_PATH, SUITE_PATH, devQueries, readJson, suiteTexts } from './suite-files.node.mjs';

const devCache = readJson(join(REPO, 'eval/dev/embeddings.json')).entries;
const items = readJson(SUITE_PATH).items;
const gibberish = readJson(GIBBERISH_PATH).strings;

function allTexts() {
  const texts = [...suiteTexts(items).map((t) => t.text), ...gibberish.map((/** @type {any} */ g) => g.text)];
  return [...new Set(texts)];
}

/** @param {Record<string, string>} entries @param {string} text */
const embedded = (entries, text) => queryTextForms(text).every((f) => embeddingKey(MODEL, f) in entries);

describe('query embeddings for the suite and gibberish texts', () => {
  it('every text has a vector for each of its forms, in eval/dev/embeddings.json or test/query-suite/embeddings.json', () => {
    const cache = readJson(SUITE_EMBEDDINGS_PATH);
    expect(cache.model).toBe(MODEL);
    expect(allTexts().filter((t) => !embedded(devCache, t) && !embedded(cache.entries, t))).toEqual([]);
  });

  it('no suite or gibberish text has cosine ≥ 0.9 with a dev text other than the four the suite allows', () => {
    const cache = readJson(SUITE_EMBEDDINGS_PATH).entries;
    /** @param {string} text */
    const vec = (text) => {
      const forms = queryTextForms(text);
      const key = embeddingKey(MODEL, forms[forms.length - 1]);
      const b64 = cache[key] ?? devCache[key];
      if (!b64) throw new Error(`no vector for ${JSON.stringify(text)}`);
      return base64ToF32(b64);
    };
    const dev = devQueries().filter((q) => !(q.id in ALLOWED_DEV));
    const devVecs = dev.map((q) => ({ id: q.id, v: vec(q.text) }));
    /** @type {string[]} */
    const hits = [];
    for (const t of allTexts()) {
      if (Object.keys(ALLOWED_DEV).some((id) => devQueries().find((q) => q.id === id)?.text === t)) continue;
      const v = vec(t);
      for (const d of devVecs) if (cosine(v, d.v) >= 0.9) hits.push(`${JSON.stringify(t)} ~ ${d.id}`);
    }
    expect(hits).toEqual([]);
  });
});
