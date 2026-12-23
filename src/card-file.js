// @ts-check
import { ROW_COLUMNS, boundTuple } from './rowhash.js';

export const CARDS_SCHEMA = 'vnm-cards/1';

export const CARD_COLUMNS = /** @type {const} */ (['code', 'title', 'department', 'faculty', 'credits', 'level', 'semesters', 'ng', 'ng_semesters',
  'exam_semesters', 'su', 'grading_basis', 'workload_hours', 'prereq_none', 'prereq_cohort_only', 'ng_allow', 'ng_rules', 'exam_dates']);

/**
 * @typedef {'production' | 'pinned' | 'fixture' | 'eval'} CardsCorpus
 * @typedef {{ schema: string, corpus: string, dataVersion: string, count: number, columns: string[], rows: string[] }} CardsFile
 */

/** @param {import('./rowhash.js').RowFields} m */
function cardValues(m) {
  const bound = boundTuple(m);
  const prerequisite = m.prerequisite ?? null;
  return [...CARD_COLUMNS.map((c) => bound[ROW_COLUMNS.indexOf(c)]), prerequisite !== null && /year/i.test(prerequisite) ? prerequisite : null];
}

/**
 * @param {import('./rowhash.js').RowFields[]} modules
 * @param {{ corpus: CardsCorpus, dataVersion: string }} o
 * @returns {CardsFile}
 */
export function buildCardsFile(modules, { corpus, dataVersion }) {
  const sorted = [...modules].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return {
    schema: CARDS_SCHEMA, corpus, dataVersion, count: sorted.length, columns: [...CARD_COLUMNS, 'year_prereq'],
    rows: sorted.map((m) => JSON.stringify(cardValues(m))),
  };
}

/** @param {CardsFile} f */
export const serializeCardsFile = (f) => `${JSON.stringify(f, null, 1)}\n`;

/** @param {string} row */
const codeOf = (row) => row.slice(2, row.indexOf('"', 2));

/**
 * @param {CardsFile} f
 * @returns {{ dataVersion: string, get: (code: string) => Record<string, any> | undefined }}
 */
export function parseCardsFile(f) {
  if (f?.schema !== CARDS_SCHEMA) throw new Error(`cards file: schema ${f?.schema}, expected ${CARDS_SCHEMA}`);
  if (f.rows.length !== f.count) throw new Error(`cards file: ${f.rows.length} rows, count ${f.count}`);
  const rowOf = new Map(f.rows.map((row) => [codeOf(row), row]));
  return {
    dataVersion: f.dataVersion,
    get(code) {
      const row = rowOf.get(code);
      if (row === undefined) return undefined;
      const values = JSON.parse(row);
      return Object.fromEntries(f.columns.map((c, i) => [c, values[i]]));
    },
  };
}
