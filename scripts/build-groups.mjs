#!/usr/bin/env node
// @ts-check
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGroupsFile, serializeGroupsFile } from '../src/groups.js';
import { corpusDataVersion, corpusModules } from './build-vocabulary.mjs';
import { builderMain, writeIfChanged } from './builder.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const OUTPUTS = Object.freeze({
  production: 'data/groups.json',
  fixture: 'test/fixtures/groups.json',
});

/**
 * @param {import('../src/groups.js').GroupInput[] & NormalisedModule[]} modules
 * @param {import('../src/groups.js').GroupsCorpus} corpus
 */
export async function groupsBytes(modules, corpus) {
  return serializeGroupsFile(buildGroupsFile(modules, { corpus, dataVersion: await corpusDataVersion(modules) }));
}

/** @param {'production' | 'pinned' | 'fixture'} corpus */
export const build = async (corpus) => groupsBytes(await corpusModules(corpus), corpus);

/** @param {NormalisedModule[]} modules */
export async function writeProductionGroups(modules) {
  await writeFile(join(ROOT, OUTPUTS.production), await groupsBytes(modules, 'production'));
  return OUTPUTS.production;
}

export const pinnedGroupsPath = async () => writeIfChanged('.data/groups/groups-pinned.json', await build('pinned'));

await builderMain(import.meta.url, {
  build, outputs: OUTPUTS,
  summary: (bytes) => {
    const g = JSON.parse(bytes);
    return `${g.counts.groups} groups, ${g.counts.members} members, data version ${g.dataVersion}`;
  },
});
