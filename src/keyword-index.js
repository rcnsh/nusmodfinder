// @ts-check
import { ftsPhrases } from './fts-query.js';
import { ftsTerm } from './porter.js';
import { compileMask, rowBlocks } from './vector-bundle.js';

export const KEYWORD_INDEX_MAGIC = 'VNMKEY01';
export const KEYWORD_INDEX_SCHEMA = 'vnm-keyword-index/1';

const TITLE_WEIGHT = 3;
const DESCRIPTION_WEIGHT = 1;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const BM25_MIN_IDF = 1e-6;

/**
 * @typedef {'production' | 'pinned' | 'fixture' | 'eval'} KeywordIndexCorpus
 * @typedef {{ schema: string, corpus: string, dataVersion: string, count: number, tokens: number, terms: number, termBytes: number }} KeywordIndexHeader
 * @typedef {{ doc: number, title: number, description: number }} Posting
 * @typedef {{
 *   header: KeywordIndexHeader, terms: string[], lengths: Uint32Array, offsets: Uint32Array, postings: Uint8Array,
 * }} KeywordIndex
 * @typedef {import('./vector-bundle.js').Bundle} Bundle
 * @typedef {import('./vector-bundle.js').Constraints} Constraints
 */

/** @param {number} n */
const align4 = (n) => Math.ceil(n / 4) * 4;

/** @param {number[]} out @param {number} value */
function writeVarint(out, value) {
  let v = value;
  while (v > 127) { out.push((v & 127) | 128); v >>>= 7; }
  out.push(v);
}

/** @param {Posting[]} postings */
function encodePostings(postings) {
  /** @type {number[]} */
  const out = [];
  let previous = -1;
  for (const { doc, title, description } of postings) {
    const once = title === 0 && description === 1;
    writeVarint(out, (doc - previous) * 2 + (once ? 0 : 1));
    if (!once) { writeVarint(out, title); writeVarint(out, description); }
    previous = doc;
  }
  return out;
}

/**
 * @param {{ corpus: KeywordIndexCorpus, dataVersion: string, lengths: number[], postingsOf: Map<string, Posting[]> }} o
 * @returns {Uint8Array}
 */
export function encodeKeywordIndex({ corpus, dataVersion, lengths, postingsOf }) {
  const terms = [...postingsOf.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const encoded = terms.map((t) => encodePostings(/** @type {Posting[]} */ (postingsOf.get(t))));
  const termBytes = new TextEncoder().encode(terms.join('\n'));
  /** @type {KeywordIndexHeader} */
  const header = {
    schema: KEYWORD_INDEX_SCHEMA, corpus, dataVersion, count: lengths.length, tokens: lengths.reduce((n, l) => n + l, 0),
    terms: terms.length, termBytes: termBytes.length,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const lengthsAt = align4(12 + headerBytes.length);
  const offsetsAt = lengthsAt + lengths.length * 4;
  const termsAt = offsetsAt + (terms.length + 1) * 4;
  const postingsAt = termsAt + termBytes.length;
  const out = new Uint8Array(postingsAt + encoded.reduce((n, p) => n + p.length, 0));
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode(KEYWORD_INDEX_MAGIC), 0);
  view.setUint32(8, headerBytes.length, true);
  out.set(headerBytes, 12);
  lengths.forEach((l, i) => view.setUint32(lengthsAt + i * 4, l, true));
  out.set(termBytes, termsAt);
  let at = 0;
  encoded.forEach((bytes, i) => {
    out.set(bytes, postingsAt + at);
    at += bytes.length;
    view.setUint32(offsetsAt + (i + 1) * 4, at, true);
  });
  return out;
}

/**
 * @param {ArrayBuffer} buffer
 * @returns {KeywordIndex}
 */
export function parseKeywordIndex(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 12
    || new TextDecoder().decode(new Uint8Array(buffer, 0, 8)) !== KEYWORD_INDEX_MAGIC) throw new Error('keyword index: bad magic');
  const headerLength = new DataView(buffer).getUint32(8, true);
  /** @type {KeywordIndexHeader} */
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 12, headerLength)));
  if (header.schema !== KEYWORD_INDEX_SCHEMA) throw new Error(`keyword index: schema ${header.schema}, this Worker reads ${KEYWORD_INDEX_SCHEMA}`);
  const lengthsAt = align4(12 + headerLength);
  const offsetsAt = lengthsAt + header.count * 4;
  const termsAt = offsetsAt + (header.terms + 1) * 4;
  const postingsAt = termsAt + header.termBytes;
  const offsets = new Uint32Array(buffer, offsetsAt, header.terms + 1);
  const terms = new TextDecoder().decode(new Uint8Array(buffer, termsAt, header.termBytes)).split('\n');
  if (terms.length !== header.terms || buffer.byteLength !== postingsAt + offsets[header.terms]) throw new Error('keyword index: size does not match its header');
  return { header, terms, offsets, lengths: new Uint32Array(buffer, lengthsAt, header.count), postings: new Uint8Array(buffer, postingsAt) };
}

/** @param {string[]} terms @param {string} term */
function lowerBound(terms, term) {
  let lo = 0;
  let hi = terms.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (terms[mid] < term) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * @param {KeywordIndex} index
 * @param {{ token: string, prefix: boolean }} phrase
 * @returns {[number, number]}
 */
function termRange({ terms }, { token, prefix }) {
  const term = ftsTerm(token);
  if (term === '') return [0, 0];
  const from = lowerBound(terms, term);
  let to = from;
  if (prefix) while (to < terms.length && terms[to].startsWith(term)) to++;
  else if (terms[from] === term) to = from + 1;
  return [from, to];
}

/**
 * @param {KeywordIndex} index
 * @param {[number, number]} range
 * @param {Float64Array} frequency
 * @returns {number[]}
 */
function addFrequencies({ postings, offsets }, [from, to], frequency) {
  /** @type {number[]} */
  const docs = [];
  let at = offsets[from];
  const varint = () => {
    let value = 0;
    let shift = 0;
    let byte;
    do { byte = postings[at++]; value |= (byte & 127) << shift; shift += 7; } while (byte > 127);
    return value;
  };
  for (let t = from; t < to; t++) {
    let doc = -1;
    while (at < offsets[t + 1]) {
      const head = varint();
      doc += head >>> 1;
      const weight = head & 1 ? varint() * TITLE_WEIGHT + varint() * DESCRIPTION_WEIGHT : DESCRIPTION_WEIGHT;
      if (frequency[doc] === 0) docs.push(doc);
      frequency[doc] += weight;
    }
  }
  return docs;
}

/**
 * @param {KeywordIndex} index
 * @param {{ token: string, prefix: boolean }[]} phrases
 * @returns {Float64Array}
 */
export function bm25Scores(index, phrases) {
  const { header: { count, tokens }, lengths } = index;
  const averageLength = tokens / count;
  const scores = new Float64Array(count);
  const frequency = new Float64Array(count);
  for (const phrase of phrases) {
    const docs = addFrequencies(index, termRange(index, phrase), frequency);
    const idf = Math.log((count - docs.length + 0.5) / (docs.length + 0.5));
    const weight = idf <= 0 ? BM25_MIN_IDF : idf;
    for (const doc of docs) {
      const f = frequency[doc];
      scores[doc] += weight * ((f * (BM25_K1 + 1)) / (f + BM25_K1 * (1 - BM25_B + BM25_B * lengths[doc] / averageLength)));
      frequency[doc] = 0;
    }
  }
  return scores;
}

/**
 * @param {KeywordIndex} index
 * @param {Bundle} bundle
 * @param {string} query
 * @param {Constraints} constraints
 * @param {number} limit
 * @param {import('./fts-query.js').FtsTerms} [terms]
 * @returns {string[]}
 */
export function keywordSearch(index, bundle, query, constraints, limit, terms) {
  const phrases = ftsPhrases(query, terms);
  if (phrases.length === 0) return [];
  const scores = bm25Scores(index, phrases);
  const mask = compileMask(bundle, constraints);
  /** @type {number[]} */
  const docs = [];
  for (const [from, to] of constraints.ranges ? rowBlocks(bundle, constraints.ranges) : [[0, bundle.count]]) {
    for (let doc = from; doc < to; doc++) if (scores[doc] > 0 && (!mask || mask(doc))) docs.push(doc);
  }
  return docs.sort((a, b) => scores[b] - scores[a] || a - b).slice(0, limit).map((doc) => bundle.codes[doc]);
}
