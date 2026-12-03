// OnFailure handler: `tg-agent alert <unit>` runs from tg-agent-alert@.service when a unit fails.
// It sends metadata only (unit, result, time), never journal lines, at most once per unit per interval.
import path from 'node:path';
import { readJson, writeJsonAtomic } from './fsutil.js';
import { zonedParts } from './quiet.js';

const UNIT = /^[A-Za-z0-9@._:\\-]{1,200}$/;
const RESULT = /^[a-z-]{1,40}$/;

/**
 * @param {{unit: string, result?: string, stateDir: string, timeZone: string, minIntervalHours: number,
 *          clock?: () => number, outbox: {notify: (m: {text: string, key: string}) => Promise<string>}, log: any}} o
 * @returns {Promise<'sent'|'queued'|'duplicate'|'rate_limited'|'deduped'>}
 */
export async function runAlert({ unit, result, stateDir, timeZone, minIntervalHours, clock = Date.now, outbox, log }) {
  if (!UNIT.test(String(unit))) throw Object.assign(new Error('invalid unit name'), { code: 'BAD_UNIT' });
  const res = RESULT.test(String(result ?? '')) ? String(result) : 'unknown';
  const now = clock();
  const file = path.join(stateDir, 'alerts.json');
  const state = readJson(file, { last: {}, days: {} });
  const p = zonedParts(now, timeZone);
  const dayKey = `${unit}|${p.date}`;

  if (now - (state.last[unit] ?? 0) < minIntervalHours * 3600_000) {
    log.info('alert_rate_limited', { unit });
    return 'rate_limited';
  }
  if (state.days[dayKey]) {
    log.info('alert_deduped', { unit });
    return 'deduped';
  }
  const text = `Failed: ${unit} (${res}) at ${p.date} ${p.hm} ${timeZone}. Check the journal on the host.`;
  const outcome = await outbox.notify({ text, key: dayKey });
  state.last[unit] = now;
  state.days[dayKey] = true;
  for (const k of Object.keys(state.days)) {
    if (k.split('|')[1] < zonedParts(now - 7 * 86400_000, timeZone).date) delete state.days[k];
  }
  writeJsonAtomic(file, state);
  log.info('alert_handled', { unit, outcome });
  return /** @type {any} */ (outcome);
}
