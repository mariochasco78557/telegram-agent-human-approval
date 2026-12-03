// Load and validate the JSON config. Unknown keys are an error (a typo must not silently disable a guard).
import fs from 'node:fs';
import path from 'node:path';

export const EXECUTOR_TYPES = Object.freeze(['note', 'deadline', 'reply_draft']);

/** Defaults double as the schema: every allowed key appears here, with the expected type. */
export const DEFAULTS = Object.freeze({
  owner: { chat_id: 0, user_id: 0 },
  timezone: 'Europe/Madrid',
  quiet: { weekdays: [1, 2, 3, 4, 5], start: '08:00', end: '20:00', holidays: [] },
  limits: {
    concurrency: 2,
    queue: 10,
    timeout_s: 120,
    max_turns: 10,
    max_proposals_per_turn: 3,
    max_message_chars: 4000,
    daily_model_calls: 200,
  },
  cards: { ttl_hours: 24, purge_days: 30 },
  autonomy: { note: 'approve', deadline: 'approve', reply_draft: 'approve' },
  model: { command: 'claude', name: 'claude-sonnet-5-5', max_budget_usd: 0 },
  telegram: { api_base: 'https://api.telegram.org', poll_timeout_s: 50, ipv4_first: true },
  alerts: { min_interval_hours: 6 },
  privacy: { command: null },
  paths: { data_dir: './data' },
});

export class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.code = 'CONFIG_INVALID';
  }
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/**
 * Merge `raw` over `schema`, rejecting unknown keys and wrong types.
 * @param {any} raw @param {any} schema @param {string} where
 * @returns {any}
 */
function merge(raw, schema, where) {
  if (typeOf(raw) !== 'object') throw new ConfigError(`${where}: expected object`);
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!(key in schema)) throw new ConfigError(`${where}.${key}: unknown key`);
  }
  for (const [key, def] of Object.entries(schema)) {
    const val = key in raw ? raw[key] : def;
    const want = typeOf(def);
    const got = typeOf(val);
    if (want === 'object') {
      out[key] = merge(val ?? {}, def, `${where}.${key}`);
    } else if (want === 'null') {
      if (got !== 'null' && !(got === 'array' && val.every((s) => typeof s === 'string') && val.length > 0)) {
        throw new ConfigError(`${where}.${key}: expected null or a non-empty argv array`);
      }
      out[key] = val;
    } else {
      if (got !== want) throw new ConfigError(`${where}.${key}: expected ${want}, got ${got}`);
      out[key] = val;
    }
  }
  return out;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/** @param {any} c */
function semanticChecks(c) {
  const errors = [];
  if (!intIn(c.owner.chat_id, 1, Number.MAX_SAFE_INTEGER)) errors.push('owner.chat_id must be a positive integer');
  if (!intIn(c.owner.user_id, 1, Number.MAX_SAFE_INTEGER)) errors.push('owner.user_id must be a positive integer');
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: c.timezone });
  } catch {
    errors.push(`timezone: unknown IANA zone "${c.timezone}"`);
  }
  if (!HHMM.test(c.quiet.start) || !HHMM.test(c.quiet.end)) errors.push('quiet.start/end must be HH:MM');
  if (c.quiet.start >= c.quiet.end) errors.push('quiet.start must be before quiet.end');
  if (!c.quiet.weekdays.every((d) => intIn(d, 1, 7))) errors.push('quiet.weekdays: integers 1 (Mon) to 7 (Sun)');
  if (!c.quiet.holidays.every((d) => typeof d === 'string' && DATE.test(d))) errors.push('quiet.holidays: YYYY-MM-DD');
  const L = c.limits;
  if (!intIn(L.concurrency, 1, 8)) errors.push('limits.concurrency: 1..8');
  if (!intIn(L.queue, 0, 100)) errors.push('limits.queue: 0..100');
  if (!intIn(L.timeout_s, 1, 600)) errors.push('limits.timeout_s: 1..600');
  if (!intIn(L.max_turns, 1, 50)) errors.push('limits.max_turns: 1..50');
  if (!intIn(L.max_proposals_per_turn, 0, 10)) errors.push('limits.max_proposals_per_turn: 0..10');
  if (!intIn(L.max_message_chars, 1, 20000)) errors.push('limits.max_message_chars: 1..20000');
  if (!intIn(L.daily_model_calls, 1, 100000)) errors.push('limits.daily_model_calls: >= 1');
  if (!(c.cards.ttl_hours > 0 && c.cards.ttl_hours <= 168)) errors.push('cards.ttl_hours: (0, 168]');
  if (!intIn(c.cards.purge_days, 1, 3650)) errors.push('cards.purge_days: >= 1');
  for (const [k, v] of Object.entries(c.autonomy)) {
    if (!EXECUTOR_TYPES.includes(k)) errors.push(`autonomy.${k}: unknown executor`);
    if (v !== 'approve' && v !== 'auto') errors.push(`autonomy.${k}: "approve" or "auto"`);
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(c.model.command)) errors.push('model.command: plain executable name or path');
  if (!/^[a-z0-9.-]+$/.test(c.model.name)) errors.push('model.name: model id like claude-sonnet-5-5');
  if (!(c.model.max_budget_usd >= 0)) errors.push('model.max_budget_usd: >= 0');
  if (!/^https?:\/\/[^\s/]+$/.test(c.telegram.api_base)) errors.push('telegram.api_base: scheme://host, no path');
  if (!intIn(c.telegram.poll_timeout_s, 0, 90)) errors.push('telegram.poll_timeout_s: 0..90');
  if (!(c.alerts.min_interval_hours > 0)) errors.push('alerts.min_interval_hours: > 0');
  if (errors.length) throw new ConfigError(errors.join('; '));
}

/** @template T @param {T} o @returns {T} */
export function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

/**
 * @param {any} raw parsed JSON
 * @param {{baseDir?: string}} [opts] directory that relative paths are resolved against
 */
export function validateConfig(raw, { baseDir = process.cwd() } = {}) {
  const c = merge(raw, DEFAULTS, 'config');
  semanticChecks(c);
  c.paths.data_dir = path.resolve(baseDir, c.paths.data_dir);
  return deepFreeze(c);
}

/** @param {string} file */
export function loadConfig(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ConfigError(`cannot read ${path.basename(file)}: ${/** @type {Error} */ (e).message}`);
  }
  return validateConfig(raw, { baseDir: path.dirname(path.resolve(file)) });
}
