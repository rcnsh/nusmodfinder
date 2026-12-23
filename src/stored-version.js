// @ts-check
import { HASHES_SQL, verifiedRowHash } from './admin-hashes.js';
import { dataVersion } from './rowhash.js';

const KEY = 'data_version';

/** @param {D1Database | D1DatabaseSession} db */
export const storedVersionStatement = (db) => db.prepare('SELECT value FROM meta WHERE key = ?').bind(KEY);

/** @param {D1Database} db */
export const forgetVersionStatement = (db) => db.prepare('DELETE FROM meta WHERE key = ?').bind(KEY);

/**
 * @param {D1Database} db
 * @returns {Promise<string | null>}
 */
async function versionOfRows(db) {
  const { results } = /** @type {D1Result<import('./rowhash.js').ModuleRow>} */ (await db.prepare(HASHES_SQL).all());
  const rows = await Promise.all(results.map(async (r) => ({ code: r.code, rowHash: await verifiedRowHash(r) })));
  const verified = rows.flatMap(({ code, rowHash }) => (rowHash === null ? [] : [{ code, rowHash }]));
  return verified.length === rows.length ? dataVersion(verified) : null;
}

/**
 * @param {D1Database} db
 * @returns {Promise<string | null>}
 */
export async function recordVersion(db) {
  const pending = `pending:${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(KEY, pending, now).run();
  const version = await versionOfRows(db);
  if (version === null) {
    await forgetVersionStatement(db).run();
    return null;
  }
  const recorded = await db.prepare('UPDATE meta SET value = ? WHERE key = ? AND value = ?').bind(version, KEY, pending).run();
  return recorded.meta.changes === 1 ? version : null;
}
