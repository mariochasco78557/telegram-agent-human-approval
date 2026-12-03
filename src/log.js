// JSON-lines logger. Secrets are scrubbed from every line; message content is never logged by default.

const BOT_URL = /\/bot[^/\s"]+\//g;
const BOT_TOKEN = /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g;
const CONTENT_KEYS = new Set(['text', 'body', 'prompt', 'message', 'payload', 'title', 'query']);

/** Values registered here are removed from every log line, whatever their shape. */
const secrets = new Set();

/** @param {string} value */
export function registerSecret(value) {
  if (typeof value === 'string' && value.length >= 8) secrets.add(value);
}

/** @param {unknown} s @returns {string} */
export function scrub(s) {
  let out = String(s).replace(BOT_URL, '/bot<redacted>/').replace(BOT_TOKEN, '<redacted-token>');
  for (const secret of secrets) out = out.split(secret).join('<redacted>');
  return out;
}

/** @param {Record<string, unknown>} fields @param {boolean} logContent */
function sanitize(fields, logContent) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!logContent && CONTENT_KEYS.has(k) && v != null) out[k] = { chars: String(typeof v === 'string' ? v : JSON.stringify(v)).length };
    else if (v instanceof Error) out[k] = { code: /** @type {any} */ (v).code, message: v.message };
    else out[k] = v;
  }
  return out;
}

/**
 * @param {{write?: (line: string) => void, logContent?: boolean, clock?: () => number, quiet?: boolean}} [opts]
 */
export function createLogger({ write = (l) => process.stderr.write(l), logContent = false, clock = Date.now, quiet = false } = {}) {
  /** @type {Record<string, number>} */
  const counters = {};
  const emit = (level) => (event, fields = {}) => {
    if (quiet && level !== 'error') return;
    const line = JSON.stringify({ ts: new Date(clock()).toISOString(), level, event, ...sanitize(fields, logContent) });
    write(scrub(line) + '\n');
  };
  return {
    debug: emit('debug'),
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
    /** @param {string} name */
    count(name) {
      counters[name] = (counters[name] ?? 0) + 1;
      return counters[name];
    },
    counters,
  };
}

/** A logger that discards everything; handy in tests. */
export const nullLogger = createLogger({ write: () => {} });
