// @ts-check
import { CATALOGUE_ROWS_SQL, adminHashes, d1Query, storedCatalogueKey, verifiedCatalogueHash } from './admin-hashes.js';
import { DEFAULT_MODEL, EMBEDDING_DIMS } from './embedding.js';
import { bad, json, upstream } from './http.js';
import { computeFacets } from './modules.js';
import { ROW_COLUMNS, UPSERT_SET, boundTuple, catalogueRowHash, fieldsFromRow, rowHash, storedVectorMetadata, vectorizeMetadata } from './rowhash.js';
import { forgetVersionStatement, recordVersion } from './stored-version.js';
import { base64ToFloat32, float32ToBase64, suGrading } from './vector-bundle.js';

/**
 * @typedef {{
 *   code: string, title: string, description: string, credits: number | null,
 *   department: string | null, faculty: string | null, level: number | null,
 *   semesters: number[], workload: string | null, prerequisite: string | null,
 *   preclusion: string | null, acadYear: string, text: string, textHash: string,
 *   ng: boolean, ngSemesters?: number[],
 * }} IngestModule
 */

/**
 * @param {Request} request
 * @param {Env} env
 */
function ingestGuard(request, env) {
  if (!env.INGEST_SECRET) return json({ error: 'not_found' }, 404);
  const auth = request.headers.get('authorization') ?? '';
  if (auth !== `Bearer ${env.INGEST_SECRET}`) return json({ error: 'unauthorized' }, 401);
  return null;
}

const acceptedAt = () => Date.now();

const GET_BY_IDS_CHUNK = 20;
const DELETE_LIMIT = 100;
const VERIFY_SAMPLE_LIMIT = 100;
export const VECTORS_LIMIT = 1000;
const D1_PARAMS = 100;


/** @param {Request} request */
const d1OnlyOf = (request) => new URL(request.url).searchParams.get('d1Only') === '1';

/**
 * @param {D1Database} db
 * @param {string[]} codes
 * @returns {Promise<{ rows: Map<string, import('./rowhash.js').ModuleRow>, results: D1Result[] }>}
 */
async function rowsFor(db, codes) {
  if (codes.length === 0) return { rows: new Map(), results: [] };
  /** @type {D1PreparedStatement[]} */
  const stmts = [];
  for (let i = 0; i < codes.length; i += D1_PARAMS) {
    const chunk = codes.slice(i, i + D1_PARAMS);
    stmts.push(db.prepare(`SELECT ${ROW_COLUMNS.join(', ')}, row_hash FROM modules WHERE code IN (${chunk.map(() => '?').join(',')})`).bind(...chunk));
  }
  const results = /** @type {D1Result<import('./rowhash.js').ModuleRow>[]} */ (await db.batch(stmts));
  return { rows: new Map(results.flatMap((r) => r.results).map((r) => [r.code, r])), results };
}

/** @param {D1Result[]} results */
const metaOf = (results) => ({
  rows_read: results.reduce((n, r) => n + (r.meta?.rows_read ?? 0), 0),
  rows_written: results.reduce((n, r) => n + (r.meta?.rows_written ?? 0), 0),
});

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleHashes(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;
  return json(await adminHashes(d1Query(env.DB), { embeddingModel: env.EMBEDDING_MODEL ?? DEFAULT_MODEL }));
}

/**
 * @param {Env} env
 * @param {string[]} ids
 */
async function getVectors(env, ids) {
  /** @type {Map<string, VectorizeVector>} */
  const out = new Map();
  for (let i = 0; i < ids.length; i += GET_BY_IDS_CHUNK) {
    for (const v of await env.VECTORIZE.getByIds(ids.slice(i, i + GET_BY_IDS_CHUNK))) out.set(v.id, v);
  }
  return out;
}

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleIngest(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;

  /** @type {{ modules?: (IngestModule & { reembed?: boolean })[] } | null} */
  let body;
  try { body = await request.json(); } catch { return bad('Body must be JSON.'); }
  const batch = body?.modules;
  if (!Array.isArray(batch) || batch.length === 0) return bad('Body must be { modules: [...] } with at least one module.');
  if (batch.length > 100) return bad(`Batch of ${batch.length} exceeds the 100-module limit.`);
  if (d1OnlyOf(request)) return writeRows(env, batch, { embedded: 0, mutationId: null, sentAt: null, d1Only: true });

  /** @type {Map<string, VectorizeVector['values']>} */
  const values = new Map();
  const reuse = new Map(batch.filter((m) => m.reembed === false).map((m) => [m.code, m]));
  try {
    for (const [id, v] of await getVectors(env, [...reuse.keys()])) {
      const m = reuse.get(id);
      if (m && v.values?.length === EMBEDDING_DIMS && v.metadata?.textHash === m.textHash) values.set(id, v.values);
    }
  } catch (err) {
    return upstream('vectorize', err);
  }
  const toEmbed = batch.filter((m) => !values.has(m.code));

  if (toEmbed.length) {
    try {
      const out = /** @type {{ data?: number[][] }} */ (
        await env.AI.run(env.EMBEDDING_MODEL ?? DEFAULT_MODEL, { text: toEmbed.map((m) => m.text) }));
      const embeddings = out?.data;
      if (!Array.isArray(embeddings) || embeddings.length !== toEmbed.length) {
        throw new Error(`Expected ${toEmbed.length} embeddings, got ${embeddings?.length}`);
      }
      toEmbed.forEach((m, i) => values.set(m.code, embeddings[i]));
    } catch (err) {
      return upstream('workers-ai', err);
    }
  }

  /** @type {string} */
  let mutationId;
  /** @type {number} */
  let sentAt;
  try {
    const mutation = await env.VECTORIZE.upsert(batch.map((m) => ({
      id: m.code,
      values: /** @type {VectorizeVector['values']} */ (values.get(m.code)),
      metadata: vectorizeMetadata(m),
    })));
    mutationId = mutation.mutationId;
    sentAt = acceptedAt();
  } catch (err) {
    return upstream('vectorize', err);
  }
  return writeRows(env, batch, { embedded: toEmbed.length, mutationId, sentAt });
}

/**
 * @param {Env} env
 * @param {IngestModule[]} batch
 * @param {{ embedded: number, mutationId: string | null, sentAt: number | null, d1Only?: boolean }} done
 */
async function writeRows(env, batch, { embedded, mutationId, sentAt, d1Only }) {
  try {
    const hashes = await Promise.all(batch.map((m) => rowHash(m)));
    const stmt = env.DB.prepare(
      `INSERT INTO modules (${ROW_COLUMNS.join(', ')}, row_hash)
       VALUES (${ROW_COLUMNS.map(() => '?').join(',')},?)
       ON CONFLICT(code) DO UPDATE SET ${UPSERT_SET}`,
    );
    const results = await env.DB.batch([forgetVersionStatement(env.DB), ...batch.map((m, i) => stmt.bind(...boundTuple(m), hashes[i]))]);
    return json({
      upserted: batch.length, embedded, reused: d1Only ? 0 : batch.length - embedded,
      mutationId, sentAt, ...(d1Only ? { d1Only: true } : {}), meta: metaOf(results),
    });
  } catch (err) {
    return upstream('d1', err);
  }
}

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleDelete(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;
  /** @type {any} */
  let body;
  try { body = await request.json(); } catch { return bad('Body must be JSON.'); }
  const codes = body?.codes;
  if (!Array.isArray(codes) || codes.length === 0 || !codes.every((c) => typeof c === 'string' && c.length > 0)) {
    return bad('Body must be { codes: [...] } with at least one module code.');
  }
  if (codes.length > DELETE_LIMIT) return bad(`${codes.length} codes exceed the ${DELETE_LIMIT}-code limit.`);
  const marks = codes.map(() => '?').join(',');
  if (d1OnlyOf(request)) {
    try {
      const forgot = await forgetVersionStatement(env.DB).run();
      const res = /** @type {D1Result<{ code: string }>} */ (await env.DB.prepare(
        `DELETE FROM modules WHERE code IN (${marks}) RETURNING code`).bind(...codes).all());
      return json({ deleted: res.results.length, codes: res.results.map((r) => r.code), mutationId: null, sentAt: null, d1Only: true, meta: metaOf([forgot, res]) });
    } catch (err) {
      return upstream('d1', err);
    }
  }

  /** @type {D1Result[]} */
  let cleared;
  try {
    cleared = await env.DB.batch([
      forgetVersionStatement(env.DB),
      env.DB.prepare(`UPDATE modules SET text_hash = '', row_hash = NULL WHERE code IN (${marks})`).bind(...codes),
    ]);
  } catch (err) {
    return upstream('d1', err);
  }
  /** @type {string} */
  let mutationId;
  /** @type {number} */
  let sentAt;
  try {
    mutationId = (await env.VECTORIZE.deleteByIds(codes)).mutationId;
    sentAt = acceptedAt();
  } catch (err) {
    return upstream('vectorize', err);
  }
  try {
    const res = /** @type {D1Result<{ code: string }>} */ (await env.DB.prepare(
      `DELETE FROM modules WHERE code IN (${marks}) RETURNING code`).bind(...codes).all());
    return json({ deleted: res.results.length, codes: res.results.map((r) => r.code), mutationId, sentAt, meta: metaOf([...cleared, res]) });
  } catch (err) {
    return upstream('d1', err);
  }
}

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleVectorizeInfo(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;
  try {
    return json(await env.VECTORIZE.describe());
  } catch (err) {
    return upstream('vectorize', err);
  }
}

/** @param {Record<string, unknown> | undefined} m */
const canonicalMetadata = (m) => JSON.stringify(Object.fromEntries(
  Object.entries(m ?? {}).filter(([, v]) => v !== null && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))));

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleVerify(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;
  /** @type {any} */
  let body;
  try { body = await request.json(); } catch { return bad('Body must be JSON.'); }
  const sampleSize = Math.min(Number.isInteger(body?.sampleSize) ? body.sampleSize : VERIFY_SAMPLE_LIMIT, VERIFY_SAMPLE_LIMIT);
  if (sampleSize < 0) return bad('sampleSize must not be negative.');
  if (body?.sample !== undefined && (!Array.isArray(body.sample) || body.sample.length > VERIFY_SAMPLE_LIMIT)) {
    return bad(`sample must be an array of at most ${VERIFY_SAMPLE_LIMIT} codes.`);
  }

  /** @type {D1Result<import('./rowhash.js').ModuleRow>} */
  let rows;
  try {
    rows = await env.DB.prepare(`SELECT ${ROW_COLUMNS.join(', ')}, row_hash FROM modules ORDER BY code`).all();
  } catch (err) {
    return upstream('d1', err);
  }
  const byCode = new Map(rows.results.map((r) => [r.code, r]));
  /** @type {Map<string, import('./rowhash.js').RowFields>} */
  const fields = new Map();
  const rowHashDrift = [];
  const missingRowHash = [];
  for (const r of rows.results) {
    /** @type {string | null} */
    let recomputed = null;
    try {
      const f = fieldsFromRow(r);
      recomputed = await rowHash(f);
      fields.set(r.code, f);
    } catch {
      rowHashDrift.push({ code: r.code, stored: r.row_hash ?? null, recomputed });
      continue;
    }
    if (r.row_hash == null) missingRowHash.push(r.code);
    else if (recomputed !== r.row_hash) rowHashDrift.push({ code: r.code, stored: r.row_hash, recomputed });
  }
  if (body?.preDeploy === true) {
    /** @type {Awaited<ReturnType<typeof storedCatalogueKey>>} */
    let catalogue;
    try {
      catalogue = await storedCatalogueKey(d1Query(env.DB));
    } catch (err) {
      return upstream('d1', err);
    }
    return json({
      codes: [...byCode.keys()],
      catalogueKey: catalogue.key,
      rowHash: { checked: rows.results.length, drift: rowHashDrift, missing: missingRowHash },
      rows: rows.results.flatMap((r) => {
        const f = fields.get(r.code);
        return f ? [{
          code: r.code, textHash: r.text_hash, rowHash: r.row_hash ?? null, semesters: f.semesters, level: f.level,
          credits: f.credits, faculty: f.faculty, ng: f.ng, ngSemesters: f.ngSemesters ?? [],
          examSemesters: f.examSemesters ?? [], su: f.su === true, suGrading: suGrading(f.gradingBasis),
          workloadHours: f.workloadHours ?? null, prereqNone: f.prereqNone === true, prereqCohortOnly: f.prereqCohortOnly === true,
          ngAllow: f.ngAllow ?? 0, ngRules: f.ngRules ?? null, examDates: f.examDates ?? [],
          acadYear: r.acad_year,
        }] : [];
      }),
      meta: metaOf(catalogue.result ? [rows, /** @type {D1Result} */ (catalogue.result)] : [rows]),
    });
  }

  /** @type {string[]} */
  let sample = body?.sample ?? [];
  if (body?.sample === undefined) {
    const codes = [...byCode.keys()];
    for (let i = codes.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [codes[i], codes[j]] = [codes[j], codes[i]];
    }
    sample = codes.slice(0, sampleSize).sort();
  }
  /** @type {Map<string, VectorizeVector>} */
  let vectors;
  try {
    vectors = await getVectors(env, sample);
  } catch (err) {
    return upstream('vectorize', err);
  }
  const missingVectors = [];
  const metadataDrift = [];
  /** @type {Record<string, string>} */
  const values = {};
  for (const code of sample) {
    const v = vectors.get(code);
    if (!v) { if (byCode.has(code)) missingVectors.push(code); continue; }
    if (body?.returnValues === true && v.values) values[code] = float32ToBase64(/** @type {ArrayLike<number>} */ (v.values));
    const f = fields.get(code);
    if (!f) continue;
    const expected = storedVectorMetadata(f);
    if (canonicalMetadata(v.metadata) !== canonicalMetadata(expected)) {
      metadataDrift.push({ code, expected, actual: v.metadata ?? null });
    }
  }
  return json({
    codes: [...byCode.keys()],
    rowHash: { checked: rows.results.length, drift: rowHashDrift, missing: missingRowHash },
    sample: { checked: sample.length, codes: sample, missingVectors, metadataDrift, ...(body?.returnValues === true ? { values } : {}) },
    meta: metaOf([rows]),
  });
}

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleVectors(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;
  /** @type {any} */
  let body;
  try { body = await request.json(); } catch { return bad('Body must be JSON.'); }
  const codesOk = (/** @type {unknown} */ xs) => Array.isArray(xs) && xs.length > 0 && xs.length <= VECTORS_LIMIT
    && xs.every((c) => typeof c === 'string' && c.length > 0) && new Set(xs).size === xs.length;

  if (body?.deleteIds !== undefined) {
    if (!codesOk(body.deleteIds)) return bad(`deleteIds must be 1 to ${VECTORS_LIMIT} distinct module codes.`);
    /** @type {string[]} */
    const ids = body.deleteIds;
    let read;
    try { read = await rowsFor(env.DB, ids); } catch (err) { return upstream('d1', err); }
    const held = ids.filter((c) => read.rows.has(c));
    if (held.length) return bad(`Refusing to delete vectors D1 still holds: ${held.slice(0, 10).join(', ')}${held.length > 10 ? ', …' : ''}.`);
    try {
      const { mutationId } = await env.VECTORIZE.deleteByIds(ids);
      return json({ deleted: ids.length, mutationId, sentAt: acceptedAt(), meta: metaOf(read.results) });
    } catch (err) {
      return upstream('vectorize', err);
    }
  }

  if (!codesOk(body?.ids) || typeof body?.values !== 'string') {
    return bad(`Body must be { ids: [1 to ${VECTORS_LIMIT} distinct codes], values: base64 float32 } or { deleteIds: [...] }.`);
  }
  /** @type {string[]} */
  const ids = body.ids;
  /** @type {Float32Array} */
  let values;
  try { values = base64ToFloat32(body.values); } catch (err) { return bad(`values: ${/** @type {Error} */ (err).message}`); }
  if (values.length !== ids.length * EMBEDDING_DIMS) {
    return bad(`values holds ${values.length} floats; ${ids.length} ids need ${ids.length * EMBEDDING_DIMS}.`);
  }
  if (!values.every((x) => Number.isFinite(x))) return bad('values must all be finite.');
  let read;
  try { read = await rowsFor(env.DB, ids); } catch (err) { return upstream('d1', err); }
  const unknown = ids.filter((c) => !read.rows.has(c));
  if (unknown.length) return bad(`D1 holds no row for ${unknown.slice(0, 10).join(', ')}${unknown.length > 10 ? ', …' : ''}; nothing was upserted.`);
  try {
    const { mutationId } = await env.VECTORIZE.upsert(ids.map((id, i) => ({
      id,
      values: Array.from(values.subarray(i * EMBEDDING_DIMS, (i + 1) * EMBEDDING_DIMS)),
      metadata: vectorizeMetadata(fieldsFromRow(/** @type {import('./rowhash.js').ModuleRow} */ (read.rows.get(id)))),
    })));
    return json({ upserted: ids.length, mutationId, sentAt: acceptedAt(), meta: metaOf(read.results) });
  } catch (err) {
    return upstream('vectorize', err);
  }
}

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleFacetsRebuild(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;

  /** @type {import('./modules.js').NgList | null} */
  let ngList = null;
  const text = await request.text();
  if (text.trim() !== '') {
    /** @type {any} */
    let body;
    try { body = JSON.parse(text); } catch { return bad('Body must be JSON.'); }
    if (body?.ngList !== undefined) {
      const { updatedAsAt, source, count } = body.ngList ?? {};
      const okString = (/** @type {unknown} */ v) => v === null || typeof v === 'string';
      if (!okString(updatedAsAt) || !okString(source) || !Number.isInteger(count) || count < 0) {
        return bad('ngList must be { updatedAsAt: string | null, source: string | null, count: non-negative integer }.');
      }
      ngList = { updatedAsAt, source, count };
    }
  }

  try {
    const now = new Date().toISOString();
    const upsertMeta = env.DB.prepare(
      `INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    if (ngList) await upsertMeta.bind('ng_list', JSON.stringify(ngList), now).run();
    const facets = await computeFacets(env.DB);
    await upsertMeta.bind('facets', JSON.stringify(facets), now).run();
    const version = await recordVersion(env.DB);
    return json({
      rebuilt: 'facets', faculties: facets.faculties.length, levels: facets.levels.length, ng: facets.ng.count,
      ngListUpdatedAsAt: facets.ng.updatedAsAt, dataVersion: version,
    });
  } catch (err) {
    return upstream('d1', err);
  }
}

export const CATALOGUE_LIMIT = 100;

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleCatalogueHashes(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;
  try {
    const table = await env.DB.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'catalogue_only'").first();
    if (!table) return json({ ok: false, rows: null });
    const { results } = /** @type {D1Result<{ code: string, title: string, description: string | null, acad_year: string, row_hash: string | null }>} */ (
      await env.DB.prepare(CATALOGUE_ROWS_SQL).all());
    const hashes = await Promise.all(results.map((r) => verifiedCatalogueHash(r)));
    return json({ ok: true, rows: Object.fromEntries(results.map((r, i) => [r.code, hashes[i]])) });
  } catch (err) {
    return upstream('d1', err);
  }
}

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function handleCatalogue(request, env) {
  const denied = ingestGuard(request, env);
  if (denied) return denied;
  /** @type {any} */
  let body;
  try { body = await request.json(); } catch { return bad('Body must be JSON.'); }
  const upsert = body?.upsert ?? [];
  const del = body?.delete ?? [];
  const okRow = (/** @type {any} */ r) => typeof r?.code === 'string' && r.code !== '' && typeof r.title === 'string' && r.title !== ''
    && (r.description === null || typeof r.description === 'string') && typeof r.acadYear === 'string' && r.acadYear !== '';
  if (!Array.isArray(upsert) || !Array.isArray(del) || upsert.length + del.length === 0
    || !upsert.every(okRow) || !del.every((c) => typeof c === 'string' && c !== '')) {
    return bad('Body must be { upsert?: [{ code, title, description, acadYear }], delete?: [codes] } with at least one entry.');
  }
  if (upsert.length > CATALOGUE_LIMIT || del.length > CATALOGUE_LIMIT) return bad(`At most ${CATALOGUE_LIMIT} rows to upsert and ${CATALOGUE_LIMIT} codes to delete per call.`);
  try {
    const hashes = await Promise.all(upsert.map((/** @type {any} */ r) => catalogueRowHash(r)));
    const put = env.DB.prepare(
      `INSERT INTO catalogue_only (code, title, description, acad_year, row_hash) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET title = excluded.title, description = excluded.description,
         acad_year = excluded.acad_year, row_hash = excluded.row_hash`);
    const drop = env.DB.prepare('DELETE FROM catalogue_only WHERE code = ?');
    const results = await env.DB.batch([
      ...upsert.map((/** @type {any} */ r, /** @type {number} */ i) => put.bind(r.code, r.title, r.description, r.acadYear, hashes[i])),
      ...del.map((/** @type {string} */ c) => drop.bind(c)),
    ]);
    return json({ upserted: upsert.length, deleted: del.length, meta: metaOf(results) });
  } catch (err) {
    return upstream('d1', err);
  }
}
