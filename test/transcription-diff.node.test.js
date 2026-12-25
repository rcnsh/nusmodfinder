// @ts-check
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffTranscriptions, main, mapIds, normaliseRuleQuote } from '../scripts/transcription-diff.mjs';
import { REPO, Y } from './year-fakes.node.mjs';

/** @type {string} */
const B_PATH = join(REPO, JSON.parse(readFileSync(join(REPO, `data/ng-sources-${Y}.json`), 'utf8')).transcription);
const A_PATH = B_PATH.replace(/-b\.json$/, '-a.json');
const rules = (/** @type {string} */ p) => JSON.parse(readFileSync(p, 'utf8')).rules;
const A = rules(A_PATH);
const B = rules(B_PATH);

describe('transcription-diff', () => {
  it('maps B\'s ids to A\'s by quote: renamed, kept, ambiguous only where two rules share a quote and place', () => {
    const r = mapIds(A, B);
    expect(r.renamed).toContainEqual({ from: 'C-urop-fass', to: 'C-urops-fass' });
    expect(r.renamed).toContainEqual({ from: 'E-offerings-list', to: 'E-not-in-offerings' });
    expect(r.kept.length + r.renamed.length + r.ambiguous.length + r.added.length).toBe(B.length);
    expect(r.ambiguous.map((x) => x.id).sort()).toEqual(['1-socanth-grad-approval', '1-socanth-grad-only', '4-mse-closed-1', '4-mse-closed-2']);
    const targets = [...r.kept.map((k) => k.lastId), ...r.renamed.map((x) => x.to)];
    expect(new Set(targets).size).toBe(targets.length);
  });

  it('a rule whose quote is new is added; one whose quote is gone is dropped; a same-id same-quote rule is kept', () => {
    const last = [{ id: 'X-1', section: 'A', quote: 'Old “sentence”.' }, { id: 'X-2', section: 'A', quote: 'Gone.' }];
    const next = [{ id: 'X-1b', section: 'A', quote: "old 'sentence'" }, { id: 'X-3', section: 'A', quote: 'New.' }];
    expect(mapIds(/** @type {any} */ (last), /** @type {any} */ (next))).toEqual({
      kept: [], renamed: [{ from: 'X-1b', to: 'X-1' }], ambiguous: [], added: ['X-3'], dropped: ['X-2'],
    });
    expect(mapIds(/** @type {any} */ (last), /** @type {any} */ (last)).kept).toHaveLength(2);
    expect(normaliseRuleQuote('Courses — “Level 4000”')).toBe('courses level 4000');
  });

  it('diffTranscriptions names the facts only one side has, and the titles that differ beyond case and punctuation', () => {
    const rule = (/** @type {string} */ id, /** @type {string} */ code, /** @type {string} */ title) => /** @type {any} */ ({ id, section: 'A', department: null, page: 1, kind: 'closed', students: 'all', scope: { codes: [{ code, title }] } });
    expect(diffTranscriptions([rule('a1', 'AA1', 'Art & Craft'), rule('a2', 'AA2', 'Old'), rule('a3', 'AA3', 'X')], [rule('b1', 'AA1', 'art, craft'), rule('b2', 'AA2', 'New'), rule('b4', 'AA4', 'Y')])).toEqual({
      shared: 2, sizeA: 3, sizeB: 3, titleDiffs: [{ code: 'AA2', a: ['Old'], b: ['New'] }],
      onlyA: [{ fact: 'code:AA3 | closed | all | L-', rules: ['a3@p1'] }], onlyB: [{ fact: 'code:AA4 | closed | all | L-', rules: ['b4@p1'] }],
    });
  });

  it('the CLI prints the id map', () => {
    /** @type {string[]} */
    const lines = [];
    expect(main(['--map-to', A_PATH, B_PATH], { log: (m) => lines.push(m) })).toBe(0);
    expect(lines.join('\n')).toMatch(/^C-urop-fass -> C-urops-fass$/m);
  });
});
