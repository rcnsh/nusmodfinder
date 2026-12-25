#!/usr/bin/env node
// @ts-check
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, devices, webkit } from '@playwright/test';
import { hiddenCodeLine, hiddenCodeStamp, partialCodeLine } from '../public/explain.js';
import { semLabel } from '../public/format.js';
import { readDetail, detailExpected, detailProblems } from '../test/ui/detail-fields.mjs';
import { axeViolations } from '../test/ui/support.mjs';
import { CLOSED_KINDS, GAP_MS, drawDetails, drawHidden, loadModules, parseArgs, rng } from './live-check-plan.mjs';
import { PAGE_TIMEOUT_MS, UA, createRecorder, createSite, firstLine } from './live-site.mjs';
import { recordedLiveRun } from './run-record.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/**
 * @param {import('@playwright/test').Page} page
 * @param {number} stamps
 * @returns {Promise<string[]>}
 */
async function foldProblems(page, stamps) {
  await page.locator('#results > li.card').first().waitFor({ state: 'visible', timeout: PAGE_TIMEOUT_MS });
  return page.evaluate(async (want) => {
    await document.fonts.ready;
    const out = [];
    if (window.scrollY !== 0) out.push(`scrolled to ${window.scrollY}`);
    const first = document.querySelector('#results > li.card');
    const unofficial = document.querySelector('h1 .unofficial');
    if (!/\(?unofficial\)?/.test(unofficial?.textContent ?? '')) out.push('the header doesn\'t say "unofficial"');
    const status = [...(first?.querySelectorAll('.exchange-status') ?? [])];
    if (status.length !== want) out.push(`${status.length} status stamps, expected ${want}`);
    /** @type {[string, Element | null | undefined][]} */
    const parts = [['"unofficial"', unofficial], ['the search box', document.getElementById('q')], ['Search', document.getElementById('go')],
      ['the first code', first?.querySelector('.code')], ['the first title', first?.querySelector('.title')], ...status.map((s, i) => /** @type {[string, Element]} */ ([`status ${i + 1}`, s]))];
    for (const [name, el] of parts) {
      const r = el?.getBoundingClientRect();
      if (!r || r.width === 0 || r.top < 0 || r.left < 0 || r.bottom > window.innerHeight || r.right > window.innerWidth) out.push(`${name} not wholly in view`);
    }
    return out;
  }, stamps);
}

/**
 * @param {ReturnType<typeof parseArgs> & { onSend?: (path: string) => void }} opts
 * @returns {Promise<import('./live-site.mjs').Outcome[]>}
 */
async function run(opts) {
  const modules = await loadModules(opts.corpus);
  const r = rng(opts.seed);
  const details = drawDetails(modules, r);
  const hidden = drawHidden(modules, r);
  console.log(`live-check: ${opts.url}, ${opts.corpus} modules (${modules.length}), seed ${opts.seed}`);
  console.log(`detail draw: ${details.map((d) => `${d.m.code} (${d.stratum})`).join(', ')}`);
  console.log(`hidden draw: ${hidden.closed.map((c) => `${c.m.code} (${c.kind}, Sem ${c.sem}, ${c.study})`).join(', ')}; partial ${hidden.partial ? `${hidden.partial.prefix} (Sem ${hidden.partial.sem}, ${hidden.partial.study})` : 'none'}`);
  if (opts.dryRun) return [];

  const site = createSite(opts);
  const { out, record } = createRecorder();
  let now = 'start';

  try {
    now = 'health';
    {
      const problems = [];
      /** @type {any} */
      let h = null;
      try {
        const res = await site.fetch('/health', now);
        try { h = JSON.parse(res.body.toString('utf8')); } catch { problems.push(`not JSON (HTTP ${res.status})`); }
      } catch (err) {
        problems.push(`no answer: ${firstLine(err)}`);
      }
      if (h) {
        const dataVersion = JSON.parse(readFileSync(`${ROOT}src/data-version.json`, 'utf8')).version;
        const head = opts.expectCommit || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT }).toString().trim();
        if (h.ok !== true) problems.push('ok is not true');
        if (opts.expectCommit === 'none') { if (h.versionTag !== null) problems.push(`versionTag ${h.versionTag}, expected none`); }
        else if (typeof h.versionTag !== 'string' || h.versionTag.length < 7 || !head.startsWith(h.versionTag)) problems.push(`versionTag ${h.versionTag}, expected a prefix of ${head}`);
        if (h.dataVersion !== dataVersion) problems.push(`dataVersion ${h.dataVersion}, expected ${dataVersion}`);
        if (h.vectors?.corpus !== opts.corpus) problems.push(`vectors.corpus ${h.vectors?.corpus}, expected ${opts.corpus}`);
      }
      record('/health traces the commit', problems, h ? `versionTag ${h.versionTag}, versionId ${h.versionId}, dataVersion ${h.dataVersion}, ${h.vectors?.corpus} bundle` : '');
    }

    const browser = await chromium.launch();
    const desk = await browser.newContext({ viewport: { width: 1280, height: 800 }, userAgent: UA });
    await site.route(desk, 'chromium', () => now);
    const page = await desk.newPage();
    page.setDefaultTimeout(PAGE_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS);
    /**
     * @param {string} name
     * @param {[number, number][]} sizes
     */
    const axeHere = async (name, sizes) => {
      const problems = [];
      for (const scheme of /** @type {const} */ (['light', 'dark'])) {
        for (const [width, height] of sizes) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.setViewportSize({ width, height });
          for (const v of await axeViolations(page)) problems.push(`${scheme} ${width}: ${v}`);
        }
      }
      await page.emulateMedia({ colorScheme: 'light' });
      await page.setViewportSize({ width: 1280, height: 800 });
      record(`axe, every rule: ${name}, light and dark`, problems, 'zero violations');
    };

    try {
      now = 'first screen';
      await page.goto(`${opts.url}/`);
      await page.locator('#setupSources td').nth(1).filter({ hasNotText: '…' }).waitFor({ state: 'attached' });
      await axeHere('the first screen', [[1280, 800], [390, 664]]);

      for (const { stratum, m } of details) {
        now = `detail ${m.code}`;
        let problems;
        try {
          await page.goto(`${opts.url}/?q=${encodeURIComponent(m.code)}&open=${encodeURIComponent(m.code)}`);
          problems = detailProblems(await readDetail(page, m.code, PAGE_TIMEOUT_MS), detailExpected(m));
        } catch (err) {
          problems = [firstLine(err)];
        }
        record(`detail ${m.code} (${stratum})`, problems, 'every field');
      }
      now = 'axe detail';
      await axeHere(`an open detail (${details.at(-1)?.m.code})`, [[1280, 800], [390, 664]]);

      const facets = JSON.parse(site.memory.get('/facets')?.body.toString('utf8') ?? 'null');
      for (const c of hidden.closed) {
        now = `hidden ${c.m.code}`;
        const problems = [];
        try {
          await page.goto(`${opts.url}/?q=${c.m.code}&sem=${c.sem}&ng=1&study=${c.study}`);
          const li = page.locator(`#status .hidden-codes li[data-code="${c.m.code}"]`);
          await li.locator('.hc-stamp .st').waitFor();
          const body = JSON.parse(site.memory.get(`/module/${c.m.code}`)?.body.toString('utf8') ?? 'null');
          const filters = { sem: c.sem, ng: true, study: c.study };
          const line = hiddenCodeLine({ code: c.m.code, sem: String(c.sem), study: c.study, exchange: body?.exchange, sources: facets?.ngSources ?? null, module: body, filters });
          const stamp = hiddenCodeStamp({ sem: String(c.sem), study: c.study, exchange: body?.exchange });
          const got = await li.evaluate((el) => ({
            why: el.querySelector('.why')?.textContent ?? '', stamp: el.querySelector('.hc-stamp')?.textContent ?? '',
            button: el.querySelector('.switch-sem')?.textContent ?? null,
          }));
          if (got.why !== line) problems.push(`line "${got.why}", expected "${line}"`);
          if (got.stamp !== stamp.text) problems.push(`stamp "${got.stamp}", expected "${stamp.text}"`);
          if (got.stamp !== c.stamp) problems.push(`stamp "${got.stamp}", expected "${c.stamp}" for a code ${c.kind}`);
          const wantButton = c.otherOpen ? `Switch to ${semLabel(c.sem === 1 ? 2 : 1)} to see ${c.m.code}` : null;
          if (got.button !== wantButton) problems.push(`switch ${JSON.stringify(got.button)}, expected ${JSON.stringify(wantButton)}`);
          if (await page.locator(`#results [data-code="${c.m.code}"], #results [data-variant="${c.m.code}"]`).count()) problems.push('shown as a result');
        } catch (err) {
          problems.push(firstLine(err));
        }
        record(`hidden code ${c.m.code} (${c.kind}; Sem ${c.sem}, ${c.study})`, problems, 'its own reasons, stamp and switch');
      }
      now = 'axe hidden';
      if (hidden.closed.length) await axeHere(`a hidden code (${hidden.closed.at(-1)?.m.code})`, [[1280, 800], [390, 664]]);
      if (hidden.closed.length < CLOSED_KINDS.length) record('hidden codes drawn', [`${hidden.closed.length} of ${CLOSED_KINDS.length} kinds found`]);

      if (hidden.partial) {
        const p = hidden.partial;
        now = `partial ${p.prefix}`;
        const problems = [];
        try {
          await page.goto(`${opts.url}/?q=${p.prefix}&sem=${p.sem}&ng=1&study=${p.study}`);
          const want = partialCodeLine({ prefix: p.prefix, sem: String(p.sem), study: p.study, otherHasResults: p.otherHasResults });
          const wantButton = p.otherHasResults ? `See ${semLabel(p.sem === 1 ? 2 : 1)} courses` : null;
          await page.waitForFunction(() => !!document.querySelector('#status .see-other') || /either semester/.test(document.querySelector('#status .partial')?.textContent ?? ''));
          const got = await page.evaluate(() => ({ line: document.querySelector('#status .partial')?.textContent ?? null, button: document.querySelector('#status .see-other')?.textContent ?? null, cards: document.querySelectorAll('#results > li.card').length }));
          if (got.line !== want) problems.push(`line ${JSON.stringify(got.line)}, expected "${want}"`);
          if (got.button !== wantButton) problems.push(`button ${JSON.stringify(got.button)}, expected ${JSON.stringify(wantButton)}`);
          if (got.cards) problems.push(`${got.cards} results shown`);
        } catch (err) {
          problems.push(firstLine(err));
        }
        record(`partial code ${p.prefix} (Sem ${p.sem}, ${p.study})`, problems, 'the line and the button');
      } else {
        record('partial code drawn', ['no prefix is emptied at any drawn semester and year']);
      }

      const FOLD = /** @type {const} */ ([['Sem 1', `/?q=ACC1701XB&sem=1&ng=1&study=ug2`, 1], ['both semesters', `/?q=ACC1701XB&ng=1&study=ug2`, 2]]);
      for (const [engine, launch, ctxOpts] of /** @type {const} */ ([
        ['chromium 390×664', null, { viewport: { width: 390, height: 664 }, userAgent: UA }],
        ['webkit iPhone 13', webkit, (() => { const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } = devices['iPhone 13']; return { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent }; })()],
      ])) {
        const b = launch ? await launch.launch() : browser;
        try {
          const ctx = await b.newContext(ctxOpts);
          await site.route(ctx, engine.split(' ')[0], () => now);
          const p = await ctx.newPage();
          p.setDefaultTimeout(PAGE_TIMEOUT_MS);
          p.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS);
          for (const [label, path, stamps] of FOLD) {
            now = `fold ${engine} ${label}`;
            let problems;
            try {
              await p.goto(`${opts.url}${path}`);
              problems = await foldProblems(p, stamps);
            } catch (err) {
              problems = [firstLine(err)];
            }
            record(`fold, ${engine}: ACC1701XB, ${label}`, problems, 'the header, the bar and the first entry in view');
          }
          await ctx.close();
        } finally {
          if (launch) await b.close();
        }
      }
    } finally {
      await browser.close();
    }
  } catch (err) {
    record(`the run (stopped at ${now})`, [firstLine(err)]);
  }
  const failed = out.filter((o) => !o.pass).length;
  site.log({ check: 'summary', url: opts.url, corpus: opts.corpus, seed: opts.seed, sent: site.network.length, pass: out.length - failed, fail: failed, failures: out.filter((o) => !o.pass) });
  console.log(`\nlive-check: ${out.length - failed} of ${out.length} checks pass, ${failed} fail; ${site.network.length} requests sent, at least ${GAP_MS / 1000} s apart; log ${opts.log}`);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`live-check: ${/** @type {Error} */ (err).message}`);
    process.exit(2);
  }
  const outcomes = opts.dryRun ? await run(opts) : await recordedLiveRun('live-check', opts, run);
  process.exit(outcomes.some((o) => !o.pass) ? 1 : 0);
}
