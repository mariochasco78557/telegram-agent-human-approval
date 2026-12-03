// Single-consumer long polling with a persisted offset.
import path from 'node:path';
import { readJson, writeJsonAtomic } from '../fsutil.js';

export class PollerError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{api: {call: Function}, stateDir: string, pollTimeoutS: number, onUpdate: (u: any) => Promise<unknown>,
 *          log: any, sleep?: (ms: number) => Promise<void>, maxBackoffS?: number}} deps
 */
export function createPoller({ api, stateDir, pollTimeoutS, onUpdate, log, sleep = sleepMs, maxBackoffS = 60 }) {
  const offsetFile = path.join(stateDir, 'offset.json');
  let offset = readJson(offsetFile, { offset: 0 }).offset;
  let stopped = false;
  const abort = new AbortController();

  /** Refuse to start if a webhook is set: deleting it silently could break another deployment. */
  async function assertNoWebhook() {
    const info = await api.call('getWebhookInfo');
    if (info?.url) throw new PollerError('WEBHOOK_SET', 'a webhook is configured for this token; remove it deliberately first');
  }

  async function pollOnce() {
    const updates = await api.call(
      'getUpdates',
      { offset, timeout: pollTimeoutS, allowed_updates: ['message', 'callback_query'] },
      { timeoutMs: (pollTimeoutS + 10) * 1000, signal: abort.signal },
    );
    for (const u of updates) {
      try {
        await onUpdate(u);
      } catch (e) {
        log.error('update_failed', { update_id: u.update_id, error: e });
      }
      offset = u.update_id + 1;
      writeJsonAtomic(offsetFile, { offset });
    }
    return updates.length;
  }

  async function run() {
    await assertNoWebhook();
    let backoffS = 1;
    while (!stopped) {
      try {
        await pollOnce();
        backoffS = 1;
      } catch (e) {
        const err = /** @type {any} */ (e);
        if (stopped) break;
        if (err.code === 409) throw new PollerError('CONFLICT', 'another getUpdates consumer or a webhook is active');
        if (err.code === 401 || err.code === 404) throw new PollerError('UNAUTHORIZED', 'token rejected by Telegram');
        log.warn('poll_failed', { error: err, retry_in_s: backoffS });
        await sleep(backoffS * 1000);
        backoffS = Math.min(backoffS * 2, maxBackoffS);
      }
    }
  }

  return {
    run,
    pollOnce,
    assertNoWebhook,
    stop() {
      stopped = true;
      abort.abort();
    },
    get offset() {
      return offset;
    },
  };
}
