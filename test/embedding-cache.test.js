// @ts-check
import { beforeAll, describe, expect, it } from 'vitest';
import { denseCircuit } from '../src/upstream.js';
import { createFakes } from './fakes.js';
import { callJson, seed } from './helpers.js';

/** @type {import('./fakes.js').Fakes} */
let fakes;
beforeAll(async () => { fakes = await seed(); });

const embeds = () => fakes.ai.calls.length;
const cached = { keepCache: true };

describe('query embeddings are cached by text', () => {
  it('a changed filter reuses the embedding and answers what a fresh one does', async () => {
    await callJson('/search?q=embedding%20reuse%20robotics', { fakes });
    const before = embeds();
    const reused = await callJson('/search?q=Embedding%20%20Reuse%20robotics&level=3', { fakes, ...cached });
    expect(embeds()).toBe(before);
    expect(reused.headers.get('server-timing')).toContain('embed;desc=cached');
    const fresh = await callJson('/search?q=embedding%20reuse%20robotics&level=3', { fakes });
    expect(embeds()).toBe(before + 1);
    expect(reused.body).toEqual(fresh.body);
  });

  it('another text, and a mode with no dense half, never read it', async () => {
    await callJson('/search?q=embedding%20first%20text', { fakes });
    const before = embeds();
    await callJson('/search?q=embedding%20second%20text', { fakes, ...cached });
    expect(embeds()).toBe(before + 1);
    await callJson('/search?q=embedding%20second%20text&mode=lexical', { fakes, ...cached });
    expect(embeds()).toBe(before + 1);
  });

  it('a corrected query keeps both embeddings', async () => {
    await callJson('/search?q=introductoin%20programming', { fakes });
    const before = embeds();
    const { body } = await callJson('/search?q=introductoin%20programming&level=1', { fakes, ...cached });
    expect(embeds()).toBe(before);
    expect(body.degraded).toBeUndefined();
  });

  it('a failed embedding is not stored', async () => {
    const down = createFakes();
    down.ai.throws('down');
    const failed = await callJson('/search?q=embedding%20outage%20text', { fakes: down });
    expect(failed.body.degraded).toMatchObject({ source: 'workers-ai' });
    const before = embeds();
    const { body } = await callJson('/search?q=embedding%20outage%20text&level=1', { fakes, ...cached });
    expect(embeds()).toBe(before + 1);
    expect(body.degraded).toBeUndefined();
  });

  it('an embedding the search could not use is not stored', async () => {
    const malformed = createFakes();
    malformed.ai.respond = () => ({ data: [[]] });
    const bad = await callJson('/search?q=embedding%20malformed%20text', { fakes: malformed });
    expect(bad.body.degraded).toMatchObject({ source: 'dense-index' });
    const { body } = await callJson('/search?q=embedding%20malformed%20text&level=1', { fakes, ...cached });
    expect(body.degraded).toBeUndefined();
  });

  it('a cached embedding does not count as Workers AI answering', async () => {
    await callJson('/search?q=embedding%20circuit%20text', { fakes });
    const reuse = (/** @type {number} */ level) => callJson(`/search?q=embedding%20circuit%20text&level=${level}`, { fakes, ...cached, keepCircuit: true });
    denseCircuit.reset();
    denseCircuit.failure('workers-ai');
    await reuse(2);
    expect(denseCircuit.failures).toBe(1);
    denseCircuit.reset();
    denseCircuit.failure('vectorize');
    await reuse(3);
    expect(denseCircuit.failures).toBe(0);
  });
});
