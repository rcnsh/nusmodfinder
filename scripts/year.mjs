#!/usr/bin/env node
// @ts-check
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildRestrictions, dirReader, loadInputs } from './build-ng-restrictions.mjs';
import {
  ROOT, builderHashes, documentOf, htmlText, latestRevision, manifestProblems, manifestRel, ngCoursesRel, ngRestrictionsRel,
  oracleRel, overlayRel, previousYear, publishedSemesters, quoteIn, readManifest, registerRel, toConfirm, unescapeJs,
  unpublishedSemesters, yearLabel,
} from './ng-sources.mjs';
import { sourceInputsHash } from './preflight.mjs';
import { startRun } from './run-record.mjs';
import { restore as restoreSources } from './sources.mjs';

export const COUNT_TOLERANCE = 0.25;
const STUB_LINE = /^export const stub = true;?\s*$/m;
const STUB_GUIDE = { transcription: 'docs/year-refresh/brief-transcription.md', overlay: 'docs/year-refresh/overlay.md', oracle: 'docs/year-refresh/brief-oracle.md', register: 'docs/year-refresh/register.md' };
const STUB_MARK = '<!-- stub: year next -->';

/** @param {string} root @param {string} rel */
const readText = (root, rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);
/** @param {string} root @param {string} rel @returns {any} */
const readJson = (root, rel) => {
  const t = readText(root, rel);
  if (t === null) return null;
  try { return JSON.parse(t); } catch { return { unreadable: true }; }
};

/**
 * @param {string} root
 * @returns {{ where: string, year: string | null }[]}
 */
export function yearSources(root) {
  const find = (/** @type {string} */ rel, /** @type {RegExp} */ re) => ({ where: rel, year: re.exec(readText(root, rel) ?? '')?.[1] ?? null });
  const header = /Academic year (\d{4})\/(\d{2})</.exec(readText(root, 'public/index.html') ?? '');
  const corpus = readJson(root, 'data/corpus.json');
  return [
    find('scripts/lib.mjs', /export const DEFAULT_ACAD_YEAR = '(\d{4}-\d{4})'/),
    find('public/year.js', /export const DEFAULT_ACAD_YEAR = '(\d{4}-\d{4})'/),
    { where: 'public/index.html (the header)', year: header ? `${header[1]}-${Number(header[1]) + 1}` : null },
    { where: 'data/corpus.json (current)', year: corpus?.corpora?.[corpus?.current]?.year ?? null },
    { where: 'data/ng-reasons.json', year: readJson(root, 'data/ng-reasons.json')?.acadYear ?? null },
    { where: 'data/ng-unscheduled.json', year: readJson(root, 'data/ng-unscheduled.json')?.acadYear ?? null },
  ];
}

/**
 * @param {{ root?: string, year?: string }} [o]
 * @returns {{ ok: boolean, year: string, problems: string[], notes: string[] }}
 */
export function yearCheck({ root = ROOT, year } = {}) {
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const notes = [];
  const sources = yearSources(root);
  const y = year ?? sources[0].year ?? '';
  if (!y) return { ok: false, year: y, problems: ['scripts/lib.mjs has no DEFAULT_ACAD_YEAR'], notes };

  for (const s of sources) if (s.year !== y) problems.push(`year sources disagree: ${s.where} says ${s.year ?? 'nothing'}, DEFAULT_ACAD_YEAR is ${y}`);

  const manifest = readManifest(y, { root });
  const courses = readJson(root, ngCoursesRel(y));
  const restrictions = readJson(root, ngRestrictionsRel(y));
  if (!manifest) problems.push(`no source manifest ${manifestRel(y)} (npm run year -- next ${y})`);
  if (!courses) problems.push(`no ${ngCoursesRel(y)}`);
  if (!restrictions) problems.push(`no ${ngRestrictionsRel(y)}`);
  for (const [rel, data] of /** @type {[string, any][]} */ ([[manifestRel(y), manifest], [ngCoursesRel(y), courses], [ngRestrictionsRel(y), restrictions]])) {
    if (data?.unreadable) problems.push(`${rel} is not JSON`);
    if (data?.stub === true) problems.push(`${rel} is a stub (year next); fill it in`);
  }
  if (!manifest || manifest.stub || !courses || courses.stub || !restrictions || restrictions.stub) return { ok: false, year: y, problems, notes };
  for (const p of manifestProblems(manifest, y)) problems.push(`${manifestRel(y)}: ${p}`);
  for (const k of /** @type {const} */ (['transcription', 'overlay', 'oracle', 'register'])) {
    const text = readText(root, manifest[k]);
    if (text === null) { problems.push(`${manifestRel(y)} names ${k} ${manifest[k]}, which doesn't exist`); continue; }
    if (STUB_LINE.test(text) || text.includes(STUB_MARK)) problems.push(`${manifest[k]} is a stub (year next); its author hasn't written it yet (${STUB_GUIDE[k]})`);
  }
  if (manifest.oracle !== oracleRel(y)) problems.push(`${manifestRel(y)} names oracle ${manifest.oracle}; the selector (test/oracle/oracle.mjs) reads ${oracleRel(y)}`);
  if (manifest.overlay !== overlayRel(y)) problems.push(`${manifestRel(y)} names overlay ${manifest.overlay}, not ${overlayRel(y)}`);

  const rev = latestRevision(manifest);
  if (rev) {
    if (!rev.archive.sha256) notes.push(`archive: pending (${rev.archive.release}): ${rev.archive.pending}`);
    for (const c of toConfirm(rev)) notes.push(`to confirm (the maintainer): ${c}`);
    const list = documentOf(rev, 'ng-list');
    if (courses.acadYear !== y) problems.push(`${ngCoursesRel(y)} is for ${courses.acadYear}`);
    if (list && courses.updatedAsAt !== list.updatedAsAt) problems.push(`${ngCoursesRel(y)} says the NG list is updated as at ${courses.updatedAsAt}; the source manifest says ${list.updatedAsAt}`);
    if (restrictions.acadYear !== y) problems.push(`${ngRestrictionsRel(y)} is for ${restrictions.acadYear}`);
    if (restrictions.register !== manifest.register) problems.push(`${ngRestrictionsRel(y)} names register ${restrictions.register}; the source manifest names ${manifest.register}`);
    const want = builderHashes(rev);
    const got = restrictions.sourceSha256 ?? {};
    const files = [...new Set([...Object.keys(want), ...Object.keys(got)])].sort();
    for (const f of files) if (want[f] !== got[f]) problems.push(`${ngRestrictionsRel(y)} was built from ${f} ${got[f] ?? '(absent)'}; the ${rev.date} revision lists ${want[f] ?? '(absent)'}`);
    const reasons = readJson(root, 'data/ng-reasons.json');
    for (const [name, id] of [['Courses offered to exchange (NG) students', 'ng-list'], ['Course restrictions for exchange (NG) students', 'restrictions']]) {
      const shown = reasons?.sources?.find((/** @type {any} */ s) => s.name === name)?.updatedAsAt;
      const d = documentOf(rev, id);
      if (d && shown !== d.updatedAsAt) problems.push(`data/ng-reasons.json shows "${name}" updated as at ${shown}; the source manifest says ${d.updatedAsAt} (node scripts/build-ng-reasons.mjs)`);
    }
  }

  const published = publishedSemesters(manifest);
  for (const s of [1, 2]) {
    const has = Array.isArray(courses.semesters?.[String(s)]);
    if (published.includes(s) && !has) problems.push(`Sem ${s} is published (${manifestRel(y)}) but ${ngCoursesRel(y)} has no Sem ${s} list`);
    if (!published.includes(s) && has) problems.push(`${ngCoursesRel(y)} has a Sem ${s} list, but ${manifestRel(y)} marks Sem ${s} unpublished`);
  }
  const last = previousYear(y);
  const lastCourses = readJson(root, ngCoursesRel(last));
  for (const s of unpublishedSemesters(manifest)) {
    if (!lastCourses?.semesters?.[String(s)]) problems.push(`Sem ${s} is unpublished, so exchange mode shows ${last}'s Sem ${s} list, but ${ngCoursesRel(last)} has none`);
    else notes.push(`Sem ${s} unpublished: exchange mode shows ${yearLabel(last)}'s Sem ${s} list (${lastCourses.semesters[String(s)].length} courses), each to confirm`);
  }
  for (const s of [1, 2]) {
    const page = manifest.published?.yst?.[/** @type {'1' | '2'} */ (String(s))];
    if (typeof page === 'string' && page !== y) notes.push(`YST Sem ${s}: ${yearLabel(page)}'s page (YST hasn't published ${yearLabel(y)}'s)`);
  }

  const unscheduled = readJson(root, 'data/ng-unscheduled.json');
  if (unscheduled && unscheduled.corpus !== 'production') problems.push(`data/ng-unscheduled.json is built from the ${unscheduled.corpus} corpus, not production`);

  if (lastCourses?.semesters) {
    const lastManifest = readManifest(last, { root });
    const lastPublished = lastManifest ? publishedSemesters(lastManifest) : Object.keys(lastCourses.semesters).map(Number);
    for (const s of published.filter((x) => lastPublished.includes(x))) {
      const now = courses.semesters?.[String(s)]?.length ?? 0;
      const before = lastCourses.semesters?.[String(s)]?.length ?? 0;
      if (!before) continue;
      const moved = Math.abs(now - before) / before;
      if (moved > COUNT_TOLERANCE) problems.push(`Sem ${s}: ${now} courses, ${Math.round(moved * 100)}% away from ${last}'s ${before} (more than ${COUNT_TOLERANCE * 100}%): check the extraction filed each section under its semester`);
    }
  } else notes.push(`counts: no ${ngCoursesRel(last)} to compare with`);

  for (const q of manifest.quotes ?? []) {
    const text = readText(root, q.file);
    if (text === null) problems.push(`quote ${q.id}: ${q.file} doesn't exist`);
    else if (!quoteIn(unescapeJs(text), q.text)) problems.push(`quote ${q.id} is no longer in ${q.file}; if NUS's wording changed, update the quote index in ${manifestRel(y)} (a source-derived input: it needs a year check --full record)`);
  }
  return { ok: problems.length === 0, year: y, problems, notes };
}

/** @param {{ notes: string[], problems: string[] }} r @param {(m: string) => void} log */
function report(r, log) {
  for (const n of r.notes) log(`  note ${n}`);
  for (const p of r.problems) log(`  FAIL ${p}`);
}

/**
 * @param {{ log?: (m: string) => void, root?: string }} [o]
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export async function preflight({ root = ROOT } = {}) {
  const r = yearCheck({ root });
  if (!r.ok) return { ok: false, message: `${r.year}: ${r.problems.join('; ')}` };
  return { ok: true, message: `${r.year}: the year's sources agree${r.notes.length ? ` (${r.notes.length} note${r.notes.length === 1 ? '' : 's'}: ${r.notes[0]}${r.notes.length > 1 ? ' …' : ''})` : ''}` };
}

/**
 * @param {string} cwd
 * @returns {import('./preflight.mjs').Exec}
 */
export const execIn = (cwd) => (cmd, args) => capture(cmd, args, cwd);

/**
 * @param {import('./ng-sources.mjs').SourceDocument} d
 * @param {string} dir
 */
function documentText(d, dir) {
  const name = d.text ?? d.file;
  if (!name) return null;
  const path = join(dir, name);
  if (!existsSync(path)) return null;
  const raw = readFileSync(path, 'utf8');
  return /\.html?$/i.test(name) ? htmlText(raw) : raw;
}

/** @typedef {(path: string) => Promise<{ text: string } | { error: string }>} PdfText */

/** @type {PdfText} */
export const pdftotextReadingOrder = async (path) => {
  const r = await capture('pdftotext', [path, '-']);
  return r.error === null ? { text: r.stdout } : { error: r.error };
};

export const NG_VENV_PYTHON = '.venv/bin/python';
export const NG_VENV_SETUP = 'python3 -m venv .venv && .venv/bin/pip install pypdf';
export const EXTRACT_NG = join(ROOT, 'scripts/extract-ng.py');

/** @typedef {(o: { pdf: string, year: string, published: number[], out: string }) => Promise<{ ok: boolean, message: string }>} NgExtractor */

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {Promise<{ code: number, stdout: string, stderr: string, error: string | null }>}
 */
const capture = (cmd, args, cwd) => new Promise((resolve) => {
  execFile(cmd, args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => resolve({
    code: err ? Number(/** @type {any} */ (err).code) || 1 : 0, stdout: String(stdout), stderr: String(stderr),
    error: err ? err.message.trim().replace(/\s+/g, ' ') : null,
  }));
});

/** @param {string} root */
export async function ngVenvProblem(root) {
  const python = join(root, NG_VENV_PYTHON);
  const setup = `year check --full re-extracts the NG list with ${NG_VENV_PYTHON} and pypdf; set it up in the repo first: ${NG_VENV_SETUP}`;
  if (!existsSync(python)) return `no ${NG_VENV_PYTHON}. ${setup}`;
  const probe = await capture(python, ['-c', 'import pypdf']);
  return probe.code === 0 ? null : `${NG_VENV_PYTHON} can't import pypdf. ${setup}`;
}

/**
 * @param {string} root
 * @returns {NgExtractor}
 */
export const venvNgExtractor = (root) => async ({ pdf, year, published, out }) => {
  const why = await ngVenvProblem(root);
  if (why) return { ok: false, message: why };
  const r = await capture(join(root, NG_VENV_PYTHON), [EXTRACT_NG, pdf, '--year', year, '--published', published.join(','), '--out', out]);
  return r.code === 0 ? { ok: true, message: r.stdout.trim() } : { ok: false, message: `scripts/extract-ng.py failed (exit ${r.code}): ${(r.stderr || r.stdout).trim()}` };
};

/**
 * @param {{ year: string, rev: import('./ng-sources.mjs').Revision, published: number[], dir: string, root: string, extract: NgExtractor, out: string }} o
 * @returns {Promise<{ problem: string | null, detail: { result: string, semesters?: Record<string, number> } }>}
 */
async function checkNgList({ year, rev, published, dir, root, extract, out }) {
  const rel = ngCoursesRel(year);
  const list = documentOf(rev, 'ng-list');
  if (!list?.file) return { problem: `the ${year} ${rev.date} revision has no ng-list document with a file, so ${rel} can't be checked`, detail: { result: 'no document' } };
  const x = await extract({ pdf: join(dir, list.file), year, published, out });
  if (!x.ok || !existsSync(out)) return { problem: `${rel} could not be re-extracted from the archived ${list.file}: ${x.message}`, detail: { result: 'not extracted' } };
  const extracted = readFileSync(out, 'utf8');
  const semesters = Object.fromEntries(Object.entries(JSON.parse(extracted).semesters ?? {}).map(([sem, codes]) => [sem, /** @type {string[]} */ (codes).length]));
  const same = extracted === readText(root, rel);
  return {
    problem: same ? null : `${rel} is not what scripts/extract-ng.py writes from the archived ${list.file} `
      + `(${Object.entries(semesters).map(([sem, n]) => `Sem ${sem} ${n}`).join(', ') || 'no sections'}): a hand edit, or a list the file wasn't re-extracted from`,
    detail: { result: same ? 'byte-identical' : 'differs', semesters },
  };
}

/**
 * @param {{ root?: string, year?: string, key?: string, download?: import('./sources.mjs').Download, runsDir?: string,
 *   log?: (m: string) => void, args?: string[], env?: NodeJS.ProcessEnv, pdfText?: PdfText,
 *   extractNg?: NgExtractor }} [o]
 * @returns {Promise<{ ok: boolean, problems: string[], notes: string[], record: string | null, sourceInputsHash: string | null }>}
 */
export async function yearCheckFull({
  root = ROOT, year, key, download, runsDir, log = console.log, args = [], env = process.env, pdfText = pdftotextReadingOrder, extractNg,
} = {}) {
  const ci = yearCheck({ root, ...(year ? { year } : {}) });
  const y = ci.year;
  const problems = [...ci.problems];
  const notes = [...ci.notes].filter((n) => !n.startsWith('archive: pending'));
  const manifest = readManifest(y, { root });
  const rev = manifest && !manifest.stub ? latestRevision(manifest) : null;
  if (!ci.ok) return { ok: false, problems: [`CI mode fails first:`, ...problems], notes, record: null, sourceInputsHash: null };
  if (!rev?.archive.sha256) return { ok: false, problems: [`the ${rev?.date} revision's archive is pending (${rev?.archive.pending}): npm run sources -- publish --from <dir> first`], notes, record: null, sourceInputsHash: null };

  const exec = execIn(root);
  const quoteFiles = [...new Set((manifest?.quotes ?? []).map((q) => q.file))];
  const builderFiles = [manifest?.transcription, 'scripts/build-ng-restrictions.mjs', 'scripts/ng-sources.mjs', 'scripts/extract-ng.py'].filter((f) => typeof f === 'string');
  const dirty = await exec('git', ['status', '--porcelain', '--', 'data', 'scripts/ng-overlay', ...quoteFiles, ...builderFiles]);
  const dirt = dirty.stdout.split('\n').filter((l) => l && (/ data\/ng-/.test(l) || / scripts\/ng-overlay\//.test(l)
    || [...quoteFiles, ...builderFiles].some((f) => l.endsWith(` ${f}`))));
  if (dirty.code !== 0 || dirt.length) {
    return { ok: false, problems: [`commit the source-derived inputs (and the transcription and builder) first, so the record names their committed bytes:\n${dirt.join('\n')}`], notes, record: null, sourceInputsHash: null };
  }
  if (!extractNg) {
    const why = await ngVenvProblem(root);
    if (why) return { ok: false, problems: [why], notes, record: null, sourceInputsHash: null };
  }
  const extract = extractNg ?? venvNgExtractor(root);
  const hash = await sourceInputsHash(exec);
  const record = startRun('year check', { target: `sources archive ${rev.archive.release}`, args, cwd: root, ...(runsDir ? { dir: runsDir } : {}) });
  record.detail('mode', 'full');
  record.detail('year', y);
  record.detail('revision', rev.date);
  record.detail('sourceInputsHash', hash);
  record.detail('archiveSha256', rev.archive.sha256);
  /** @type {string | null} */
  let dir = null;
  /** @type {string | null} */
  let scratch = null;
  /** @type {string | null} */
  let lastDir = null;
  try {
    record.request('gh release download');
    const restored = await restoreSources({ year: y, revision: rev.date, root, log, env, ...(key ? { key } : {}), ...(download ? { download } : {}) });
    dir = restored.dir;
    record.read('sources archive files', { actual: restored.files.length });

    let checked = 0;
    const unarchived = [];
    for (const q of manifest?.quotes ?? []) {
      const d = documentOf(rev, q.document);
      if (!d) { problems.push(`quote ${q.id}: no document ${q.document} in the ${rev.date} revision`); continue; }
      if (d.unarchived) { unarchived.push(`${q.id} (${d.id}: ${d.unarchived})`); continue; }
      const text = documentText(d, dir);
      if (text === null) { problems.push(`quote ${q.id}: ${d.id} has no text in the archive (${d.text ?? d.file ?? 'no file'}); a PDF needs its \`text\` extraction`); continue; }
      if (quoteIn(text, q.text)) { checked++; continue; }
      const reread = d.file && /\.pdf$/i.test(d.file) ? await pdfText(join(dir, d.file)) : { text: '' };
      if ('error' in reread) {
        problems.push(`quote ${q.id} (${q.file}) is not in ${d.id}'s archived text, and pdftotext could not re-read ${d.file} in reading order `
          + `(${reread.error}); if it is missing, install poppler (brew install poppler): "${q.text}"`);
      } else if (quoteIn(reread.text, q.text)) checked++;
      else problems.push(`quote ${q.id} (${q.file}) is not in ${d.id} word for word: "${q.text}"`);
    }
    for (const u of unarchived) notes.push(`unarchived, not checked: ${u}`);
    record.detail('quotes', { checked, unarchived: unarchived.length });

    scratch = mkdtempSync(join(tmpdir(), 'vnm-year-ng-'));
    const current = await checkNgList({ year: y, rev, published: publishedSemesters(/** @type {any} */ (manifest)), dir, root, extract, out: join(scratch, 'ng-courses.json') });
    record.detail('ngList', current.detail);
    if (current.problem) problems.push(current.problem);
    const semesters = current.detail.semesters ?? {};

    const unpublished = unpublishedSemesters(/** @type {any} */ (manifest));
    const last = previousYear(y);
    if (unpublished.length) {
      const lastManifest = readManifest(last, { root });
      const lastRev = lastManifest && !lastManifest.stub ? latestRevision(lastManifest) : null;
      if (!lastManifest || !lastRev?.archive.sha256) {
        problems.push(`Sem ${unpublished.join(', ')} unpublished: exchange mode shows ${ngCoursesRel(last)}, which --full can't check: `
          + `${manifestRel(last)} ${lastManifest ? 'has no published archive' : "doesn't exist"}`);
        record.detail('ngListPrevious', { year: last, result: 'no archive' });
      } else {
        record.request('gh release download');
        const restoredLast = await restoreSources({ year: last, revision: lastRev.date, root, log, env, ...(key ? { key } : {}), ...(download ? { download } : {}) });
        lastDir = restoredLast.dir;
        record.read('sources archive files (last year\'s)', { actual: restoredLast.files.length });
        const previous = await checkNgList({
          year: last, rev: lastRev, published: publishedSemesters(lastManifest), dir: lastDir, root, extract, out: join(scratch, 'ng-courses-previous.json'),
        });
        record.detail('ngListPrevious', { year: last, ...previous.detail });
        if (previous.problem) problems.push(previous.problem);
      }
    }

    const inputs = await loadInputs({ year: y, root, revision: rev.date });
    const built = buildRestrictions({ ...inputs, sources: dirReader(dir) });
    const committed = readText(root, ngRestrictionsRel(y));
    const same = committed === built.text;
    record.detail('rules', same ? 'byte-identical' : 'differs');
    if (!same) problems.push(`${ngRestrictionsRel(y)} is not what the builder writes from the ${rev.date} documents: a hand edit, or a source the rules weren't rebuilt from`);

    const ok = problems.length === 0;
    const sections = Object.entries(semesters).map(([sem, n]) => `Sem ${sem} ${n}`).join(', ');
    const path = record.finish(ok ? 'ok' : 'failed', {
      exitCode: ok ? 0 : 1,
      message: ok ? `${checked} quotes verbatim; ${ngCoursesRel(y)} byte-identical (${sections}); ${ngRestrictionsRel(y)} byte-identical` : problems[0],
    });
    return { ok, problems, notes, record: path, sourceInputsHash: hash };
  } catch (err) {
    const message = /** @type {Error} */ (err).message;
    const path = record.finish('failed', { exitCode: 1, message });
    return { ok: false, problems: [...problems, message], notes, record: path, sourceInputsHash: hash };
  } finally {
    for (const d of [dir, lastDir, scratch]) if (d) rmSync(d, { recursive: true, force: true });
  }
}

/** @param {string} text */
export function flagCodeRows(text) {
  return text.split('\n').map((line) => (/^\|[^|]+\|/.test(line) && /\b[A-Z]{2,4}\d{4}[A-Z]{0,3}\b/.test(line) && !/re-verify/.test(line)
    ? line.replace(/^\|\s*([^|]*?)\s*\|/, '| $1 (re-verify) |') : line)).join('\n');
}

/**
 * @param {string} year
 * @param {{ root?: string }} [o]
 * @returns {{ written: string[], kept: string[] }}
 */
export function yearNext(year, { root = ROOT } = {}) {
  const last = previousYear(year);
  const lastManifest = readManifest(last, { root });
  if (!lastManifest) throw new Error(`no ${manifestRel(last)} to start ${year} from`);
  const lastOracle = readText(root, lastManifest.oracle);
  const lastRegister = readText(root, lastManifest.register);
  if (lastOracle === null || lastRegister === null) throw new Error(`${last}'s oracle or register is missing (${lastManifest.oracle}, ${lastManifest.register})`);
  const head = (/** @type {string} */ what) => `STUB (npm run year -- next ${year}): ${what} starts as ${last}'s; year check fails until it is written (docs/year-refresh/README.md).`;
  /** @type {[string, string][]} */
  const files = [
    [manifestRel(year), `${JSON.stringify({
      schema: lastManifest.schema, acadYear: year, stub: true,
      transcription: `docs/year-refresh/transcriptions/${year}-b.json`, overlay: overlayRel(year), oracle: oracleRel(year), register: registerRel(year),
      published: { ngList: { 1: false, 2: false }, yst: lastManifest.published.yst },
      revisions: [], quotes: lastManifest.quotes,
      todo: 'the revision(s) and their documents (name, url, file, sha256, updatedAsAt), the published semesters, the transcription; then delete `stub` and `todo`',
    }, null, 1)}\n`],
    [ngCoursesRel(year), `${JSON.stringify({ stub: true, acadYear: year, semesters: {} }, null, 1)}\n`],
    [ngRestrictionsRel(year), `${JSON.stringify({ stub: true, acadYear: year, rules: [] }, null, 1)}\n`],
    [overlayRel(year), `// @ts-check\nexport const stub = true;\nexport * from './${last}.mjs';\n`],
    [oracleRel(year), `export const stub = true;\n${lastOracle}`],
    [registerRel(year), `${STUB_MARK}\n<!-- ${head('the register')} Rows that name a course code are flagged re-verify. -->\n\n${flagCodeRows(lastRegister)}`],
  ];
  const written = [];
  const kept = [];
  for (const [rel, text] of files) {
    const path = join(root, rel);
    if (existsSync(path)) { kept.push(rel); continue; }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { flag: 'wx' });
    written.push(rel);
  }
  return { written, kept };
}

/** @param {string} year */
export const CHECKLIST = (year) => [
  `Year switch to ${year} (docs/year-refresh/README.md):`,
  ' 1. When: NUSMods has the year and NUS has published its Sem 1 list (about July).',
  ` 2. Scaffold: npm run year -- next ${year} (done).`,
  ' 3. Sources: save the documents by hand into a new dir; npm run sources -- hash --from <dir>; fill in the revision; npm run sources -- publish --from <dir>.',
  ' 4. Transcription: two independent transcriptions (brief-transcription.md), node scripts/transcription-diff.mjs, then --map-to last year; the register with the maintainer\'s rulings (register.md).',
  ` 5. Corpus and rules: npm run corpus -- fetch ${year}; npm run corpus -- publish --new-data-version; the overlay (overlay.md); python3 scripts/extract-ng.py <pdf> --year ${year}; node scripts/build-ng-restrictions.mjs --sources <restored dir>; node scripts/build-ng-reasons.mjs; DEFAULT_ACAD_YEAR, public/year.js and the header.`,
  ' 6. Oracle: the changed sections by a fresh author (brief-oracle.md), then agreement (npm run test:oracle).',
  ` 7. Checks: npm run year -- check --full (commit its record; it re-extracts the NG list with ${NG_VENV_PYTHON}: ${NG_VENV_SETUP}); node scripts/vectors.mjs build --corpus production --expect-count "$(node scripts/vectors.mjs data-version | cut -d' ' -f1)".`,
  ' 7b. Docs: the <!-- year:live --> sentences in README.md and docs/ name the new year and the new NG list\'s counts (npm test: test/docs-facts.node.test.js must pass).',
  ' 8. PR: CI runs oracle and rollover on the new year; merge only when complete.',
  ' 9. On merged main: npm run deploy -- --preflight; npm run d1:bookmark.',
  '10. npm run remote -- ingest --d1-only --allow-year-change --write-budget 80000; npm run remote -- verify --pre-deploy.',
  '11. npm run deploy; npm run smoke.',
  '12. npm run remote -- vectors standby; npm run remote -- verify.',
  '13. The live checks with the year\'s oracle.',
].join('\n');

const USAGE = 'usage: npm run year -- check [--full] [--key <path>] [<year>] | next <yyyy-yyyy>';

/**
 * @param {string[]} argv
 * @param {{ log?: (m: string) => void, root?: string, download?: import('./sources.mjs').Download, runsDir?: string, env?: NodeJS.ProcessEnv }} [deps]
 */
export async function main(argv, deps = {}) {
  const log = deps.log ?? console.log;
  const root = deps.root ?? ROOT;
  const [command, ...rest] = argv;
  let parsed;
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, strict: true, options: { full: { type: 'boolean' }, key: { type: 'string' } } });
  } catch (err) {
    log(`${/** @type {Error} */ (err).message}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  try {
    if (command === 'check' && !values.full) {
      const r = yearCheck({ root, ...(positionals[0] ? { year: positionals[0] } : {}) });
      log(`year check ${r.year} (CI mode)`);
      report(r, log);
      log(r.ok ? '  OK' : `  ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}`);
      return r.ok ? 0 : 1;
    }
    if (command === 'check') {
      const r = await yearCheckFull({
        root, log, args: argv, ...(positionals[0] ? { year: positionals[0] } : {}), ...(values.key ? { key: values.key } : {}),
        ...(deps.download ? { download: deps.download } : {}), ...(deps.runsDir ? { runsDir: deps.runsDir } : {}), ...(deps.env ? { env: deps.env } : {}),
      });
      log('year check --full');
      report(r, log);
      if (r.record) log(`  record ${r.record}${r.ok ? ' (commit it: the preflight needs it)' : ''}`);
      log(r.ok ? `  OK: source-derived inputs ${r.sourceInputsHash?.slice(0, 12)}…` : '  FAILED');
      return r.ok ? 0 : 1;
    }
    if (command === 'next') {
      const year = positionals[0];
      if (!year) { log(USAGE); return 2; }
      const r = yearNext(year, { root });
      for (const f of r.written) log(`wrote ${f} (stub)`);
      for (const f of r.kept) log(`kept  ${f} (exists; year next never overwrites)`);
      log(`\n${CHECKLIST(year)}`);
      return 0;
    }
    log(USAGE);
    return 2;
  } catch (err) {
    log(`year ${command}: ${/** @type {Error} */ (err).message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
