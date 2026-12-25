// @ts-check
import { describe, expect, it } from 'vitest';
import { summarise } from '../scripts/drift.mjs';
import { corpusDataVersion } from '../scripts/corpus-manifest.mjs';
import { DEFAULT_ACAD_YEAR, loadNgCourses, offeredModules } from '../scripts/lib.mjs';
import { dataVersion, rowHash } from '../src/rowhash.js';

/** @param {string} code @param {Record<string, unknown>} [o] */
const rec = (code, o = {}) => ({
  moduleCode: code, title: `Title of ${code}`, description: `What ${code} is about.`, moduleCredit: '4',
  department: 'Computer Science', faculty: 'Computing', semesterData: [{ semester: 1 }], ...o,
});
const RECORDS = [rec('CS1010'), rec('CS2030', { semesterData: [{ semester: 1 }, { semester: 2 }] }), rec('ZZ9999'), rec('XX1000', { semesterData: [] })];

describe('the drift data version', () => {
  it('is corpusDataVersion\'s, over HEAD\'s NG files for the year, as ingest computes it', async () => {
    const ng = await loadNgCourses(DEFAULT_ACAD_YEAR);
    expect(ng.available).toBe(true);
    const s = await summarise(RECORDS, DEFAULT_ACAD_YEAR, ng);
    expect(s.dataVersion).toBe(await corpusDataVersion(RECORDS, DEFAULT_ACAD_YEAR));
    const { modules } = offeredModules(RECORDS, DEFAULT_ACAD_YEAR, ng);
    expect(s.dataVersion).toBe(await dataVersion(await Promise.all(modules.map(async (m) => ({ code: m.code, rowHash: await rowHash(m) })))));
    expect(modules.find((m) => m.code === 'CS1010')?.ng).toBe(true);
  });
});
