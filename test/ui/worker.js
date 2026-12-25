// @ts-check
import worker from '../../src/index.js';
import { createFakes } from '../fakes.js';

export default {
  /**
   * @param {Request} request
   * @param {Env} env
   * @param {ExecutionContext} ctx
   */
  fetch(request, env, ctx) {
    const { ai: AI, limit: SEARCH_LIMIT, limitMinute: SEARCH_LIMIT_MINUTE } = createFakes();
    return worker.fetch(request, /** @type {Env} */ (/** @type {unknown} */ ({ ...env, AI, SEARCH_LIMIT, SEARCH_LIMIT_MINUTE })), ctx);
  },
};
