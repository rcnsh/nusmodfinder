// @ts-check
import manifest from '../data/vectors.json';
import ngReasons from '../data/ng-reasons.json';
import { encodeBundle, parseBundle } from '../src/vector-bundle.js';
import { hashEmbed } from './fakes.js';
import fixtureUnscheduled from './fixtures/ng-unscheduled.json';
import { call, fixture, TEST_INGEST_SECRET } from './helpers.js';

export const fixtureEntry = /** @type {any} */ (manifest).bundles.fixture;
export const unscheduledCodes = fixtureUnscheduled.modules.map((e) => e.code);
export const dataFiles = {
  ngReasonsAcadYear: ngReasons.acadYear,
  unscheduled: { acadYear: fixtureUnscheduled.acadYear, codes: unscheduledCodes },
  ngCodes: [...fixture.modules.filter((m) => m.ng).map((m) => m.code), ...unscheduledCodes],
};
export const knownReason = (/** @type {string} */ id) => Object.hasOwn(ngReasons.reasons, id);

/** @param {NormalisedModule[]} modules */
export async function bundleFor(modules) {
  const bytes = await encodeBundle({ corpus: 'production', embedding: 'fake-hash-embed', model: 'fake', modules, vectorOf: (m) => hashEmbed(/** @type {NormalisedModule} */ (m).text) });
  return parseBundle(/** @type {ArrayBuffer} */ (bytes.buffer));
}

/**
 * @param {() => import('./fakes.js').Fakes} getFakes
 * @param {Record<string, unknown>} [extraEnv]
 * @returns {import('../scripts/ingest-core.mjs').AdminApi}
 */
export function adminApi(getFakes, extraEnv = {}) {
  const headers = { authorization: `Bearer ${TEST_INGEST_SECRET}`, 'content-type': 'application/json' };
  /** @param {string} path @param {RequestInit} init */
  const send = async (path, init) => {
    const res = await call(path, { fakes: getFakes(), env: { INGEST_SECRET: TEST_INGEST_SECRET, ...extraEnv }, init: { ...init, headers } });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body };
  };
  return {
    get: (path) => send(path, { method: 'GET' }),
    post: (path, body) => send(path, { method: 'POST', body: JSON.stringify(body) }),
  };
}
