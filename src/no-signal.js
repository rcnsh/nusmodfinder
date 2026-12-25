// @ts-check

export const NO_SIGNAL_TAU = 0.6012585039510654;

/**
 * @param {number[]} cosines
 * @returns {number[]}
 */
export function noSignalCandidates(cosines) {
  const xs = [...cosines].sort((a, b) => a - b);
  const rank = (/** @type {number} */ p) => xs[Math.ceil(p * xs.length) - 1];
  return [...new Set([rank(0.9), rank(0.95), xs[xs.length - 1]])].map((x) => x + 1e-6);
}
