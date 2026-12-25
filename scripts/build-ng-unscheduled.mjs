#!/usr/bin/env node
// @ts-check
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { storedEligibility } from '../src/eligibility.js';
import { GROUPS_VERSION, buildGroups } from '../src/groups.js';
import { NG_UNSCHEDULED_SCHEMA, serializeNgUnscheduled } from '../src/ng-unscheduled-file.js';
import { moduleWorkload } from '../src/workload.js';
import { assertProductionCorpus, corpusDataVersion } from './build-vocabulary.mjs';
import { builderMain, writeIfChanged } from './builder.mjs';
import { CORPUS_MANIFEST_PATH, PROD_DIR, corpusPath, currentEntry, productionCorpus } from './corpus-manifest.mjs';
import { DEFAULT_ACAD_YEAR, loadNgCourses, normalise } from './lib.mjs';
import { loadPinnedCorpus } from './pinned-corpus.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const GENERATOR = 'scripts/build-ng-unscheduled.mjs';

export const OUTPUTS = Object.freeze({
  production: 'data/ng-unscheduled.json',
  fixture: 'test/fixtures/ng-unscheduled.json',
});
export const FIXTURE_SOURCE = 'test/fixtures/ng-unscheduled-source.json';

export const productionCorpusPath = () => corpusPath(currentEntry(JSON.parse(readFileSync(CORPUS_MANIFEST_PATH, 'utf8'))), PROD_DIR);

/**
 * @param {{
 *   codes: string[], records: import('./lib.mjs').NusModsRecord[], offered: import('../src/groups.js').GroupInput[],
 *   ngCourses: import('./lib.mjs').NgCourses, acadYear: string, corpus: import('../src/ng-unscheduled-file.js').NgUnscheduledCorpus,
 *   dataVersion: string,
 * }} o
 * @returns {import('../src/ng-unscheduled-file.js').NgUnscheduledFile}
 */
export function unscheduledFile({ codes, records, offered, ngCourses, acadYear, corpus, dataVersion }) {
  if (!ngCourses.available || !ngCourses.rules) throw new Error(`no NG list or restrictions for ${acadYear}`);
  const rules = ngCourses.rules;
  const byCode = new Map(records.map((r) => [r.moduleCode, r]));
  const offeredCodes = new Set(offered.map((m) => m.code));
  const sorted = [...codes].sort();
  const modules = sorted.map((code) => {
    if (offeredCodes.has(code)) throw new Error(`${code} has an offered row`);
    const sems = ngCourses.bySem.get(code);
    if (!sems) throw new Error(`${code} is not on the ${acadYear} NG list`);
    const record = byCode.get(code);
    if (!record) throw new Error(`${code} is not in moduleInfo`);
    const { module, skipped } = normalise(record, acadYear);
    if (!module) throw new Error(`${code}: ${skipped}`);
    module.ng = true;
    module.ngSemesters = sems;
    if (ngCourses.unpublished?.length) module.ngUnpublished = ngCourses.unpublished;
    return { module, ...storedEligibility(module, rules) };
  });
  const { groups } = buildGroups([...offered, ...modules.map(({ module: m }) => ({ code: m.code, title: m.title, description: m.description }))]);
  /** @type {Map<string, string[]>} */
  const groupOf = new Map();
  for (const g of groups) for (const code of g) groupOf.set(code, g);
  return {
    schema: NG_UNSCHEDULED_SCHEMA,
    generator: GENERATOR,
    corpus,
    acadYear,
    dataVersion,
    groups: GROUPS_VERSION,
    count: modules.length,
    modules: modules.map(({ module: m, ngAllow, ngRules }) => ({
      code: m.code, title: m.title, description: m.description, credits: m.credits, faculty: m.faculty,
      department: m.department, level: m.level, ngSemesters: m.ngSemesters, workload: moduleWorkload(m.workload),
      prerequisite: m.prerequisite, preclusion: m.preclusion, gradingBasis: m.gradingBasis,
      otherCodes: (groupOf.get(m.code) ?? []).filter((c) => c !== m.code), ngAllow, ngRules,
      ...(m.ngUnpublished ? { ngUnpublished: m.ngUnpublished } : {}),
    })),
  };
}

/**
 * @param {import('./lib.mjs').NusModsRecord[]} records
 * @param {NormalisedModule[]} modules
 * @param {import('../src/ng-unscheduled-file.js').NgUnscheduledCorpus} corpus
 * @param {string} acadYear
 */
async function corpusBytes(records, modules, corpus, acadYear) {
  const ngCourses = await loadNgCourses(acadYear);
  const offered = new Set(modules.map((m) => m.code));
  return serializeNgUnscheduled(unscheduledFile({
    codes: [...ngCourses.bySem.keys()].filter((c) => !offered.has(c)),
    records, offered: modules, ngCourses, acadYear, corpus, dataVersion: await corpusDataVersion(modules),
  }));
}

/**
 * @param {'production' | 'pinned' | 'fixture'} corpus
 * @returns {Promise<string>}
 */
export async function build(corpus) {
  if (corpus === 'fixture') {
    const { modules } = JSON.parse(await readFile(join(ROOT, 'test/fixtures/corpus.json'), 'utf8'));
    const { records } = JSON.parse(await readFile(join(ROOT, FIXTURE_SOURCE), 'utf8'));
    return serializeNgUnscheduled(unscheduledFile({
      codes: records.map((/** @type {{ moduleCode: string }} */ r) => r.moduleCode), records, offered: modules,
      ngCourses: await loadNgCourses(DEFAULT_ACAD_YEAR), acadYear: DEFAULT_ACAD_YEAR, corpus: 'fixture',
      dataVersion: await corpusDataVersion(modules),
    }));
  }
  if (corpus === 'pinned') {
    const c = await loadPinnedCorpus();
    return corpusBytes(c.records, c.modules, 'pinned', c.acadYear);
  }
  const { records, modules, acadYear } = await productionCorpus();
  await assertProductionCorpus(modules);
  return corpusBytes(records, modules, 'production', acadYear);
}

/** @param {NormalisedModule[]} modules */
export async function writeProductionNgUnscheduled(modules) {
  await writeFile(join(ROOT, OUTPUTS.production), await corpusBytes((await productionCorpus()).records, modules, 'production', DEFAULT_ACAD_YEAR));
  return OUTPUTS.production;
}

export const pinnedNgUnscheduledPath = async () => writeIfChanged('.data/ng-unscheduled/ng-unscheduled-pinned.json', await build('pinned'));

await builderMain(import.meta.url, {
  build, outputs: OUTPUTS,
  summary: (bytes) => {
    const f = JSON.parse(bytes);
    return `${f.count} NG-listed codes with no classes, ${f.acadYear}, data version ${f.dataVersion}`;
  },
});
