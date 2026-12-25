// @ts-check
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';
import {
  cardsAlias,
  catalogueAliases,
  FIXTURE_BUNDLE,
  FIXTURE_CARDS,
  FIXTURE_GROUPS,
  FIXTURE_KEYWORD_INDEX,
  FIXTURE_NG_UNSCHEDULED,
  FIXTURE_VOCABULARY,
  groupsAlias,
  keywordIndexAlias,
  ngUnscheduledAlias,
  vocabularyAlias,
  workerdPlugin,
} from './vitest.shared.mjs';

export default defineConfig(async () => {
  const workerd = await workerdPlugin();
  return {
    test: {
      projects: [
        {
          plugins: [workerd()],
          resolve: { alias: [{ find: 'vectors-bundle', replacement: FIXTURE_BUNDLE }, vocabularyAlias(FIXTURE_VOCABULARY), groupsAlias(FIXTURE_GROUPS), cardsAlias(FIXTURE_CARDS), keywordIndexAlias(FIXTURE_KEYWORD_INDEX), ngUnscheduledAlias(FIXTURE_NG_UNSCHEDULED), ...catalogueAliases('pinned')] },
          test: {
            name: 'workers',
            include: ['test/**/!(*.node).test.js'],
            exclude: [...configDefaults.exclude, 'test/full/**', 'test/oracle/**'],
          },
        },
        {
          test: {
            name: 'node',
            environment: 'node',
            include: ['test/**/*.node.test.js'],
            exclude: [...configDefaults.exclude, 'test/full/**', 'test/oracle/**'],
            env: { VNM_RUNS_DIR: join(tmpdir(), 'vnm-test-runs') },
          },
        },
      ],
    },
  };
});
