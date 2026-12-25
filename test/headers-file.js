// @ts-check

/**
 * @param {string} text
 * @returns {Record<string, Record<string, string>>}
 */
export function parseHeaders(text) {
  /** @type {Record<string, Record<string, string>>} */
  const rules = {};
  let path = '';
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { path = line.trim(); rules[path] = {}; continue; }
    const at = line.indexOf(':');
    rules[path][line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  return rules;
}
