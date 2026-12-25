// @ts-check
import { expect } from '@playwright/test';

/**
 * @param {import('@playwright/test').Page} page
 * @returns {string[]}
 */
export function searches(page) {
  /** @type {string[]} */
  const seen = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname === '/search') seen.push(u.search.slice(1));
  });
  return seen;
}

/** @param {import('@playwright/test').Page} page */
export const query = (page) => new URL(page.url()).search.slice(1);

/** @param {Record<string, unknown>} [over] */
export function body(over = {}) {
  return {
    query: 'networks', filters: {}, count: 1, mode: 'hybrid', interpreted: {}, retrieval: { vector: 1, lexical: 1, fused: 1 },
    results: [{ code: 'CS2105', title: 'Introduction to Computer Networks', department: 'Computer Science', faculty: 'Computing', credits: 4, semesters: [1, 2], score: 0.03 }],
    ...over,
  };
}

export const EMPTY = 'Type what you want to study in the box above, then press Search.';

/** @param {import('@playwright/test').Page} page */
export async function browse(page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Browse all courses instead' }).click();
  await page.locator('#q').waitFor({ state: 'visible' });
}

/** @param {string} q */
export const matchFor = (q) => `match “${q}”`;

/** @param {import('@playwright/test').Page} page */
export async function settled(page) {
  await expect(page.locator('#setupSources td').nth(1)).not.toHaveText('…');
  await expect(page.locator('#status')).not.toHaveText('Searching…');
  await expect(page.locator('#results .detail-loading')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#status .hidden-codes .why')]
    .filter((el) => /isn't shown with these settings\.$/.test(el.textContent ?? '')).length)).toBe(0);
  await expect.poll(() => page.evaluate(() => {
    const p = document.querySelector('#status .partial');
    return !p || !!document.querySelector('#status .see-other') || /either semester/.test(p.textContent ?? '');
  })).toBe(true);
}

export const AXE_OFF = Object.freeze(['color-contrast-enhanced']);

/** @param {import('@playwright/test').Page} page */
export async function axeViolations(page) {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  const { default: axe } = await import('axe-core');
  const every = axe.getRules().map((r) => r.ruleId).filter((id) => !AXE_OFF.includes(id));
  const { violations } = await new AxeBuilder({ page }).options({ runOnly: { type: 'rule', values: every } }).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

/** @param {import('@playwright/test').Page} page */
export const live = (page) => page.locator('#live');

/** @param {import('@playwright/test').Page} page */
export async function recordLive(page) {
  await page.addInitScript(() => {
    /** @type {any} */ (globalThis).liveLog = [];
    document.addEventListener('DOMContentLoaded', () => {
      const el = /** @type {HTMLElement} */ (document.getElementById('live'));
      new MutationObserver(() => /** @type {any} */ (globalThis).liveLog.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
    });
  });
}

/** @param {import('@playwright/test').Page} page @returns {Promise<string[]>} */
export const liveLog = (page) => page.evaluate(() => /** @type {any} */ (globalThis).liveLog);

/**
 * @param {import('@playwright/test').Page | import('@playwright/test').Locator} page
 * @param {string} name
 * @param {string} value
 */
export const pill = (page, name, value) => page.locator(`input[name="${name}"][value="${value}"]`);

/** @param {import('@playwright/test').Page} page */
export const facultyOptions = (page) => page.locator('#faculty-list [role="option"] .combo-name');

/** @param {import('@playwright/test').Page} page */
export async function openFaculty(page) {
  const box = page.locator('#faculty');
  if (await box.getAttribute('aria-expanded') !== 'true') await box.click();
  await expect(box).toHaveAttribute('aria-expanded', 'true');
}

/** @param {import('@playwright/test').Page} page @param {string} code */
export const toggle = (page, code) => page.locator(`#results button.card-toggle[data-code="${code}"]`);

/** @param {import('@playwright/test').Page} page @param {string} code */
export const card = (page, code) => page.locator('#results > li.card').filter({ has: page.locator(`button.card-toggle[data-code="${code}"]`) });

/** @param {import('@playwright/test').Page} page @param {string} code */
export async function region(page, code) {
  return page.locator(`#${await toggle(page, code).getAttribute('aria-controls')}`);
}

/** @param {string} qs */
export const at = (qs) => `/?${qs}`;

export const SL_VIEW = 'sem=1&ng=1&study=ug2&pick=CS2113.1&pick=GE2101.1&pick=PC3270.1&pick=ACC1701XA.1&alt=CS3244.1&alt=EE4407.1&view=shortlist';
export const SL_FULL_YEAR = 'sem=2&ng=1&study=ug2&pick=CS2030.1&pick=CS3244.2&pick=GE2101.1&pick=HY1101E&pick=ACC1701XA.1&pick=EN3264.1&pick=PS3251.2&pick=MA3220.1&pick=ST2137.2&pick=GES1034.1&pick=LSM2212.1&alt=CS2113.1&alt=CM3267.1&alt=PC3232.1&alt=GESS1007.1&alt=PC4262.1&alt=TS2239.2&view=shortlist';

/** @param {import('@playwright/test').Page} page */
export async function rowsIn(page) {
  await expect(page.locator('#slView')).toBeVisible();
  await expect(page.locator('#slView .sl-ehead .title', { hasText: 'Loading…' })).toHaveCount(0);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string | import('@playwright/test').Locator} target
 */
export async function activate(page, target) {
  const el = typeof target === 'string' ? page.getByRole('button', { name: target, exact: true }) : target;
  await el.focus();
  const role = await el.evaluate((x) => (x instanceof HTMLInputElement ? x.type : 'button'));
  await page.keyboard.press(role === 'checkbox' || role === 'radio' ? 'Space' : 'Enter');
}
