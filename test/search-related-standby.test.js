// @ts-check
import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { callJson, seed, seedCatalogue } from './helpers.js';

const STANDBY = { DENSE_BACKEND: 'vectorize' };
/** @type {import('./fakes.js').Fakes} */
let fakes;
beforeAll(async () => {
  fakes = await seed();
  await seedCatalogue(fakes, [['GEQ1000', 'Asking Questions', 'How to ask good questions about the world.']]);
});

describe('related on the standby', () => {
  it('with no constraint param, reads no D1 row: a neighbour whose row is gone still shows', async () => {
    const before = await callJson('/search?q=GEQ1000', { fakes, env: STANDBY });
    const related = before.body.noMatch.related;
    expect(related.length).toBe(5);
    await env.DB.prepare('DELETE FROM modules WHERE code = ?').bind(related[0]).run();
    const after = await callJson('/search?q=GEQ1000', { fakes, env: STANDBY });
    expect(after.status).toBe(200);
    expect(after.body.noMatch.related).toEqual(related);
  });
});
