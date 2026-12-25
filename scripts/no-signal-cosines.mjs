#!/usr/bin/env node
// @ts-check
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL, base64ToF32, embeddingKey, readCache } from '../eval/lib/embeddings.mjs';
import { searchParams } from '../eval/lib/sets.mjs';
import { STOPWORDS_IN_FORCE } from '../src/fts-query.js';
import { noSignalCandidates } from '../src/no-signal.js';
import { buildIntentContext, canonicalQuery, parseQuery } from '../src/query-intent.js';
import { exactSearch } from '../src/vector-bundle.js';
import { buildVocabulary, parseVocabulary } from '../src/vocabulary.js';
import { loadPinnedCorpus } from './pinned-corpus.mjs';
import { loadCheckedBundle, readVectorsManifest } from './vectors-manifest.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (/** @type {string} */ rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));

const entry = (await readVectorsManifest()).bundles.pinned;
if (!entry) throw new Error('data/vectors.json records no pinned bundle');
const { bundle } = await loadCheckedBundle(entry);
const { modules } = await loadPinnedCorpus();
const codes = new Set(bundle.codes);
const ctx = buildIntentContext({
  prefixes: Object.keys(read('data/pinned/prefixes.json').prefixes),
  catalogueCodes: read('data/pinned/catalogue-codes.json').codes,
  collision: read('data/collision-list.json').list,
  ge: read('data/ge-pillars.json'),
  stopwords: STOPWORDS_IN_FORCE,
  isOffered: (c) => codes.has(c),
  vocabulary: parseVocabulary(buildVocabulary(modules, { corpus: 'eval', dataVersion: entry.dataVersion })),
});

/** @type {Record<string, string>} */
const entries = {};
for (const rel of ['test/query-suite/embeddings.json', 'eval/dev/embeddings.json']) {
  Object.assign(entries, (await readCache(join(ROOT, rel), null, rel)).entries);
}
/** @param {string} text */
function vectorOf(text) {
  const b64 = entries[embeddingKey(MODEL, text)];
  if (!b64) throw new Error(`no committed embedding for ${JSON.stringify(text)}`);
  return base64ToF32(b64);
}

/** @param {import('../eval/lib/metrics.mjs').EvalQuery} item */
function measure(item) {
  const q = canonicalQuery(item.text.trim());
  const parsed = parseQuery(q, ctx);
  const [top] = exactSearch(bundle, vectorOf(q), /** @type {any} */ ({ ...item.filters, study: searchParams(item).study }), 1);
  return { id: item.id, noSignal: parsed.noSignal, top: top.score };
}

const gibberish = read('eval/dev/gibberish.json');
const byId = new Map(gibberish.strings.map((/** @type {any} */ s) => [s.id, s]));
const derivation = gibberish.split.derivation.map((/** @type {string} */ id) => measure(byId.get(id)));
const gate = gibberish.split.gate.map((/** @type {string} */ id) => measure(byId.get(id)));
const untagged = read('eval/dev/queries.json').queries.filter((/** @type {any} */ q) => !(q.shapes ?? []).includes('noanswer'));
const dev = untagged.map(measure);

const candidates = noSignalCandidates(derivation.map((/** @type {any} */ m) => m.top));
/** @param {{ noSignal: boolean, top: number }} m @param {number} tau */
const fires = (m, tau) => m.noSignal && m.top < tau;
const predicted = candidates.map((tau) => ({
  tau,
  gateFires: gate.filter((/** @type {any} */ m) => fires(m, tau)).length,
  derivationFires: derivation.filter((/** @type {any} */ m) => fires(m, tau)).length,
  devEmptied: dev.filter((/** @type {any} */ m) => fires(m, tau)).map((/** @type {any} */ m) => m.id),
}));

const sorted = (/** @type {any[]} */ xs) => xs.map((m) => m.top).sort((a, b) => a - b).map((x) => x.toFixed(3)).join(' ');
console.log(`derivation (${derivation.length}): ${sorted(derivation)}`);
console.log(`gate (${gate.length}): ${sorted(gate)}`);
console.log(`dev untagged (${dev.length}), noSignal ${dev.filter((/** @type {any} */ m) => m.noSignal).length}: lowest ${sorted(dev).split(' ').slice(0, 8).join(' ')}`);
console.log(`noSignal: derivation ${derivation.filter((/** @type {any} */ m) => m.noSignal).length}/${derivation.length}, gate ${gate.filter((/** @type {any} */ m) => m.noSignal).length}/${gate.length}`);
for (const p of predicted) console.log(`τ ${p.tau.toFixed(6)}: gate ${p.gateFires}/${gate.length}, derivation ${p.derivationFires}/${derivation.length}, dev emptied [${p.devEmptied.join(' ')}]`);
