// @ts-check
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileConstraintPhrases, passA } from '../src/intents.js';
import { buildIntentContext, parseQuery } from '../src/query-intent.js';
import { buildVocabulary, parseVocabulary } from '../src/vocabulary.js';

const phrases = compileConstraintPhrases(JSON.parse(readFileSync(new URL('../data/constraint-phrases.json', import.meta.url), 'utf8')));
const MODULES = [
  { title: 'Introduction to Sociology', description: 'Society and culture.' },
  { title: 'Creative Writing', description: 'Fiction and poetry writing.' },
  { title: 'Discrete Structures', description: 'Logic, sets and proofs.' },
  { title: 'Final Year Project', description: 'An independent project.' },
];
const vocabulary = parseVocabulary(buildVocabulary(MODULES, { corpus: 'fixture', dataVersion: 'x' }));
const ctx = buildIntentContext({
  prefixes: ['CS', 'SC'], catalogueCodes: [], collision: [],
  ge: { prefixes: [], genericPhrases: [], pillars: [] }, stopwords: [],
  isOffered: (/** @type {string} */ c) => ['CS1231', 'CS1231S'].includes(c), vocabulary,
  constraintPhrases: phrases,
});
const parse = (/** @type {string} */ q, /** @type {string[]} */ ignore = []) => parseQuery(q, ctx, ignore);

describe('passA', () => {
  it('reads each family and strips its phrase', () => {
    expect(passA('sociology without final exam', phrases, new Set())).toMatchObject({ text: 'sociology', exam: true });
    expect(passA('s/u-able math', phrases, new Set())).toMatchObject({ text: 'math', su: true });
    expect(passA('light workload electives', phrases, new Set())).toMatchObject({ text: 'electives', hoursBelow: 10 });
    expect(passA('history under 6 hours', phrases, new Set())).toMatchObject({ text: 'history', hoursBelow: 6 });
    expect(passA('law < 12 hours', phrases, new Set())).toMatchObject({ text: 'law', hoursBelow: 12 });
    expect(passA('no prerequisites calculus', phrases, new Set())).toMatchObject({ text: 'calculus', prereq: true });
    expect(passA('no background in coding', phrases, new Set())).toMatchObject({ text: 'in coding', prereq: true });
  });

  it('is leftmost-longest: `without final exam` strips `exam` too; a phrase needs word boundaries', () => {
    expect(passA('without final exams please', phrases, new Set()).text).toBe('please');
    expect(passA('no-exam modules', phrases, new Set())).toMatchObject({ text: 'modules', exam: true });
    expect(passA('noexam modules', phrases, new Set())).toMatchObject({ text: 'noexam modules', exam: false });
  });

  it('N is an integer 1-99; the smallest of several hour limits holds', () => {
    expect(passA('under 0 hours', phrases, new Set()).hoursBelow).toBeNull();
    expect(passA('under 100 hours', phrases, new Set()).hoursBelow).toBeNull();
    expect(passA('light workload under 6 hours', phrases, new Set()).hoursBelow).toBe(6);
  });

  it('an ignored intent\'s phrases are not read and stay in the text', () => {
    expect(passA('s/u math', phrases, new Set(['su']))).toMatchObject({ text: 's/u math', su: false });
    expect(passA('no exam math', phrases, new Set(['exam']))).toMatchObject({ text: 'no exam math', exam: false });
  });
});

describe('parseQuery step 4', () => {
  it('echoes the intents in `interpreted`, with the prereq semantics in force', () => {
    const p = parse('sociology s/u no prereq without final exam under 8 hours');
    expect(p.interpreted).toMatchObject({
      exam: 0, su: { value: 1, basis: ['CS/CU', 'su'] }, hoursBelow: 8, prereq: { value: 'none', semantics: 'ii' },
    });
    expect(p.constraints).toEqual({ exam: 0, su: 1, hoursBelow: 8, prereq: 'none' });
    expect(parse('sociology').constraints).toEqual({});
  });

  it('strips the phrases from the lexical query: `final` no longer reaches FTS', () => {
    expect(parse('no finals creative writing').lexical).toBe('creative writing');
  });

  it('strips before the code joins: `cs1231 s/u` pins CS1231, never CS1231S', () => {
    const p = parse('cs1231 s/u');
    expect(p.pins).toEqual(['CS1231']);
    expect(p.interpreted.su).not.toBeNull();
  });

  it('the dense query is stripped too, but never empty', () => {
    expect(parse('no finals creative writing').dense).toBe('creative writing');
    expect(parse('no exams').dense).toBe('no exams');
  });

  it('a constraint intent is a signal: the no-signal check never fires on it', () => {
    expect(parse('xqzv no exam').noSignal).toBe(false);
  });
});
