// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEARCH_TIMEOUT_MS, createModuleClient, createSearchClient, fetchFacets, fetchSearch, parseRetryAfter } from '../../public/api.js';

/** @param {((url: string, init: RequestInit) => Promise<Response>)[]} queue */
function fakeFetch(queue) {
  /** @type {{ url: string, signal: AbortSignal }[]} */
  const calls = [];
  /** @type {typeof fetch} */
  const f = async (input, init = {}) => {
    calls.push({ url: String(input), signal: /** @type {AbortSignal} */ (init.signal) });
    const next = queue.shift();
    if (!next) throw new Error('fakeFetch: no response queued');
    return next(String(input), init);
  };
  return { fetch: f, calls };
}

const hang = (/** @type {string} */ _url, /** @type {RequestInit} */ init) => new Promise((_, reject) => {
  const signal = /** @type {AbortSignal} */ (init.signal);
  signal.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')));
});
const jsonResponse = (/** @type {unknown} */ body, status = 200, headers = {}) => async () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });

const params = (/** @type {string} */ q) => new URLSearchParams({ q });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('search (F2)', () => {
  it('a new search aborts the one in flight, which settles as superseded, never as an error', async () => {
    const { fetch, calls } = fakeFetch([hang, jsonResponse({ count: 0, results: [] })]);
    const search = createSearchClient({ fetch });
    const first = search(params('a'));
    const second = search(params('b'));
    expect(calls[0].signal.aborted).toBe(true);
    expect(await first).toEqual({ kind: 'superseded' });
    expect(await second).toEqual({ kind: 'ok', body: { count: 0, results: [] } });
    expect(calls.map((c) => c.url)).toEqual(['/search?q=a', '/search?q=b']);
  });

  it('gives up after 10 s with a timeout error, aborting the request', async () => {
    expect(SEARCH_TIMEOUT_MS).toBe(10_000);
    const { fetch, calls } = fakeFetch([hang]);
    const pending = createSearchClient({ fetch })(params('slow'));
    await vi.advanceTimersByTimeAsync(SEARCH_TIMEOUT_MS - 1);
    expect(calls[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[0].signal.aborted).toBe(true);
    expect(await pending).toEqual({ kind: 'error', error: { code: 'timeout' } });
  });

  it('a body that is slow to arrive is covered by the same timeout', async () => {
    const slowBody = async (/** @type {string} */ _u, /** @type {RequestInit} */ init) => new Response(new ReadableStream({
      start(controller) { init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason)); },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
    const { fetch } = fakeFetch([slowBody]);
    const pending = createSearchClient({ fetch })(params('slow'));
    await vi.advanceTimersByTimeAsync(SEARCH_TIMEOUT_MS);
    expect(await pending).toEqual({ kind: 'error', error: { code: 'timeout' } });
  });

  it('abort() settles the search in flight as superseded and clears its timer', async () => {
    const { fetch, calls } = fakeFetch([hang]);
    const search = createSearchClient({ fetch });
    const pending = search(params('a'));
    search.abort();
    expect(calls[0].signal.aborted).toBe(true);
    expect(await pending).toEqual({ kind: 'superseded' });
    expect(vi.getTimerCount()).toBe(0);
    search.abort();
  });

  it('a finished search clears its timer', async () => {
    const { fetch } = fakeFetch([jsonResponse({ count: 0, results: [] })]);
    await createSearchClient({ fetch })(params('x'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a network failure is its own error, not a timeout', async () => {
    const { fetch } = fakeFetch([async () => { throw new TypeError('Failed to fetch'); }]);
    expect(await createSearchClient({ fetch })(params('x'))).toEqual({ kind: 'error', error: { code: 'network' } });
  });
});

describe('responses (F7)', () => {
  it('429 reads Retry-After in seconds, whatever the body is', async () => {
    const { fetch } = fakeFetch([
      jsonResponse({ error: 'rate_limited', message: 'Too many searches' }, 429, { 'retry-after': '60' }),
      async () => new Response('<html>slow down</html>', { status: 429, headers: { 'content-type': 'text/html', 'retry-after': '7' } }),
      async () => new Response('', { status: 429 }),
    ]);
    const search = createSearchClient({ fetch });
    expect(await search(params('a'))).toEqual({ kind: 'error', error: { code: 'rate_limited', status: 429, retryAfter: 60 } });
    expect(await search(params('b'))).toEqual({ kind: 'error', error: { code: 'rate_limited', status: 429, retryAfter: 7 } });
    expect(await search(params('c'))).toEqual({ kind: 'error', error: { code: 'rate_limited', status: 429, retryAfter: null } });
  });

  it('a non-JSON body (an HTML or plain-text error page) is handled before parsing', async () => {
    const { fetch } = fakeFetch([
      async () => new Response('<!doctype html><h1>502 Bad Gateway</h1>', { status: 502, headers: { 'content-type': 'text/html' } }),
      async () => new Response('error code: 1101', { status: 500, headers: { 'content-type': 'text/plain' } }),
      async () => new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    ]);
    const search = createSearchClient({ fetch });
    expect(await search(params('a'))).toEqual({ kind: 'error', error: { code: 'not_json', status: 502 } });
    expect(await search(params('b'))).toEqual({ kind: 'error', error: { code: 'not_json', status: 500 } });
    expect(await search(params('c'))).toEqual({ kind: 'error', error: { code: 'not_json', status: 200 } });
  });

  it('a JSON error keeps its code and status, and its other fields as `detail`, never its message', async () => {
    const { fetch } = fakeFetch([
      jsonResponse({ error: 'upstream_failure', source: 'd1', message: 'D1_ERROR: boom' }, 502),
      jsonResponse({ error: 'study-required', message: 'Exchange mode (ng=1) needs …' }, 400),
      jsonResponse({ nope: true }, 503),
      jsonResponse(['not', 'an', 'object'], 500),
    ]);
    const search = createSearchClient({ fetch });
    expect(await search(params('a'))).toEqual({ kind: 'error', error: { code: 'upstream_failure', status: 502, detail: { source: 'd1' } } });
    expect(await search(params('b'))).toEqual({ kind: 'error', error: { code: 'study-required', status: 400 } });
    expect(await search(params('c'))).toEqual({ kind: 'error', error: { code: 'http', status: 503, detail: { nope: true } } });
    expect(await search(params('d'))).toEqual({ kind: 'error', error: { code: 'http', status: 500 } });
  });
});

describe('parseRetryAfter', () => {
  it('reads delta-seconds and HTTP dates, and nothing else', () => {
    const now = Date.parse('2026-11-11T00:00:00Z');
    expect(parseRetryAfter('60', now)).toBe(60);
    expect(parseRetryAfter(' 0 ', now)).toBe(0);
    expect(parseRetryAfter('Wed, 11 Nov 2026 00:01:30 GMT', now)).toBe(90);
    expect(parseRetryAfter('Wed, 10 Nov 2026 00:00:00 GMT', now)).toBe(0);
    for (const bad of [null, '', 'soon', '-5', '1.5']) expect(parseRetryAfter(bad, now)).toBeNull();
  });
});

describe('fetchFacets (F4)', () => {
  it('fetchFacets resolves null, never rejects, when /facets fails, hangs or answers garbage', async () => {
    const { fetch } = fakeFetch([
      async () => { throw new TypeError('Failed to fetch'); },
      async () => new Response('<html>', { status: 500, headers: { 'content-type': 'text/html' } }),
      hang,
      jsonResponse({ faculties: [{ name: 'Computing', count: 3 }] }),
    ]);
    expect(await fetchFacets({ fetch })).toBeNull();
    expect(await fetchFacets({ fetch })).toBeNull();
    const hung = fetchFacets({ fetch });
    await vi.advanceTimersByTimeAsync(SEARCH_TIMEOUT_MS);
    expect(await hung).toBeNull();
    expect(await fetchFacets({ fetch })).toEqual({ faculties: [{ name: 'Computing', count: 3 }] });
  });
});

describe('/module/:code for the detail and the hidden-code lines', () => {
  it('/module/:code is fetched once per code: a second ask, even while the first is in flight, shares it', async () => {
    const { fetch, calls } = fakeFetch([jsonResponse({ code: 'CS3244', title: 'Machine Learning' })]);
    const modules = createModuleClient({ fetch });
    const [a, b] = await Promise.all([modules.get('CS3244'), modules.get('cs3244')]);
    expect(a).toEqual({ kind: 'ok', body: { code: 'CS3244', title: 'Machine Learning' } });
    expect(b).toBe(a);
    expect(await modules.get('CS3244')).toBe(a);
    expect(calls.map((c) => c.url)).toEqual(['/module/CS3244']);
  });

  it('a failure is not kept: the next ask fetches again', async () => {
    const { fetch, calls } = fakeFetch([jsonResponse({ error: 'upstream_failure' }, 502), jsonResponse({ code: 'CS3244' })]);
    const modules = createModuleClient({ fetch });
    expect(await modules.get('CS3244')).toEqual({ kind: 'error', error: { code: 'upstream_failure', status: 502 } });
    expect(await modules.get('CS3244')).toEqual({ kind: 'ok', body: { code: 'CS3244' } });
    expect(calls).toHaveLength(2);
  });

  it('a 404\'s fields pass through as `detail`, and a 404 is kept as final; a 5xx is not', async () => {
    const notFound = { error: 'not_found', message: 'NUS lists EE4407 for Sem 1, but NUSMods shows no classes.', kind: 'ng-listed', code: 'EE4407', ngSemesters: [1] };
    const { fetch, calls } = fakeFetch([jsonResponse(notFound, 404), jsonResponse({ error: 'upstream_failure', source: 'd1' }, 502), jsonResponse({ code: 'CS3244' })]);
    const modules = createModuleClient({ fetch });
    const first = await modules.get('EE4407');
    expect(first).toEqual({ kind: 'error', error: { code: 'not_found', status: 404, detail: { kind: 'ng-listed', code: 'EE4407', ngSemesters: [1] } } });
    expect(await modules.get('ee4407')).toBe(first);
    expect(await modules.get('CS3244')).toEqual({ kind: 'error', error: { code: 'upstream_failure', status: 502, detail: { source: 'd1' } } });
    expect(await modules.get('CS3244')).toEqual({ kind: 'ok', body: { code: 'CS3244' } });
    expect(calls.map((c) => c.url)).toEqual(['/module/EE4407', '/module/CS3244', '/module/CS3244']);
  });

  it('a reload skips the browser\'s cache and replaces the kept answer; a failed reload keeps it', async () => {
    const answers = [jsonResponse({ code: 'CS3244', v: 1 }), jsonResponse({ error: 'internal' }, 500), jsonResponse({ code: 'CS3244', v: 2 })];
    /** @type {unknown[]} */
    const caches = [];
    const modules = createModuleClient({ fetch: async (_url, init) => { caches.push(/** @type {any} */ (init)?.cache); return /** @type {() => Promise<Response>} */ (answers.shift())(); } });
    const first = await modules.get('CS3244');
    expect(await modules.get('CS3244', { reload: true })).toMatchObject({ kind: 'error' });
    expect(await modules.get('CS3244')).toBe(first);
    const fresh = await modules.get('CS3244', { reload: true });
    expect(fresh).toEqual({ kind: 'ok', body: { code: 'CS3244', v: 2 } });
    expect(await modules.get('CS3244')).toBe(fresh);
    expect(caches).toEqual([undefined, 'reload', 'reload']);
  });

  it('the code is encoded into the path, so a crafted one stays one segment', async () => {
    const { fetch, calls } = fakeFetch([jsonResponse({ error: 'bad_request' }, 400)]);
    await createModuleClient({ fetch }).get('../admin/x?y');
    expect(calls[0].url).toBe('/module/..%2FADMIN%2FX%3FY');
  });
});

describe('fetchSearch: a one-off search that aborts nothing (the partial code\'s other semester)', () => {
  it('leaves the main search in flight', async () => {
    const { fetch, calls } = fakeFetch([hang, jsonResponse({ count: 1, results: [{ code: 'CG3207' }] })]);
    const search = createSearchClient({ fetch });
    const main = search(params('a'));
    const other = await fetchSearch(new URLSearchParams({ q: 'CG32', sem: '2' }), { fetch });
    expect(other).toEqual({ kind: 'ok', body: { count: 1, results: [{ code: 'CG3207' }] } });
    expect(calls[0].signal.aborted).toBe(false);
    search.abort();
    expect(await main).toEqual({ kind: 'superseded' });
  });
});
