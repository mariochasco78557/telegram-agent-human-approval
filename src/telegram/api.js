// Minimal Bot API client on global fetch. Only the methods the bot needs are callable.
import { scrub } from '../log.js';

export const ALLOWED_METHODS = Object.freeze([
  'getMe',
  'getUpdates',
  'getWebhookInfo',
  'sendMessage',
  'editMessageText',
  'answerCallbackQuery',
]);

export class TelegramError extends Error {
  /** @param {string} method @param {number|string} code @param {string} description @param {number} [retryAfter] */
  constructor(method, code, description, retryAfter) {
    super(`telegram ${method} failed: ${code} ${scrub(description)}`);
    this.method = method;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{token: string, baseUrl: string, fetchImpl?: typeof fetch, timeoutMs?: number,
 *          sleep?: (ms: number) => Promise<void>, maxRetryAfterS?: number}} opts
 */
export function createTelegramApi({ token, baseUrl, fetchImpl = fetch, timeoutMs = 15000, sleep = sleepMs, maxRetryAfterS = 60 }) {
  if (!/^\d{5,12}:[A-Za-z0-9_-]{20,}$/.test(String(token))) throw new TelegramError('init', 'BAD_TOKEN', 'token has an unexpected shape');

  /**
   * @param {string} method @param {Record<string, unknown>} [params]
   * @param {{timeoutMs?: number, signal?: AbortSignal}} [opts]
   */
  async function call(method, params = {}, opts = {}) {
    if (!ALLOWED_METHODS.includes(method)) throw new TelegramError(method, 'METHOD_NOT_ALLOWED', 'not in allowlist');
    for (let attempt = 0; ; attempt++) {
      const signals = [AbortSignal.timeout(opts.timeoutMs ?? timeoutMs)];
      if (opts.signal) signals.push(opts.signal);
      let res;
      try {
        res = await fetchImpl(`${baseUrl}/bot${token}/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(params),
          signal: AbortSignal.any(signals),
        });
      } catch (e) {
        const err = /** @type {any} */ (e);
        if (opts.signal?.aborted) throw new TelegramError(method, 'ABORTED', 'stopped');
        if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new TelegramError(method, 'TIMEOUT', 'no answer in time');
        throw new TelegramError(method, 'NETWORK', String(err?.cause?.code ?? err?.message ?? err));
      }
      /** @type {any} */
      const body = await res.json().catch(() => null);
      if (body?.ok) return body.result;
      const retryAfter = Number(body?.parameters?.retry_after ?? 0);
      if (res.status === 429 && attempt === 0 && retryAfter > 0 && retryAfter <= maxRetryAfterS) {
        await sleep(retryAfter * 1000);
        continue;
      }
      throw new TelegramError(method, body?.error_code ?? res.status, body?.description ?? `http ${res.status}`, retryAfter || undefined);
    }
  }

  return { call };
}

/** Telegram messages are limited to 4096 characters; split on line breaks where possible. */
export function chunkText(text, max = 4000) {
  const out = [];
  let rest = String(text);
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.length || !out.length) out.push(rest);
  return out;
}
