// When the model is down, slow or over budget, answer from code: say what failed, show what the
// data says for simple questions, offer a retry. Never guess and never create a proposal.
import { timetableDay, deadlinesUpcoming, addDays } from '../data.js';

const REASONS = {
  TIMEOUT: 'the model did not answer in time',
  QUEUE_FULL: 'too many requests are waiting',
  DAILY_CAP: 'the daily model budget is used up',
  TOO_MANY_TURNS: 'the model needed too many steps',
  SPAWN_FAILED: 'the model CLI could not be started',
  MODEL_ERROR: 'the model returned an error',
  PRIVACY_BRIDGE: 'the privacy bridge is unavailable, so nothing was sent to the model',
};

/** @param {string} code */
export function reasonText(code) {
  const base = String(code).split(':')[0];
  return REASONS[base] ?? (base.startsWith('EXIT_') || base.startsWith('KILLED_') ? 'the model process failed' : 'unexpected error');
}

/**
 * @param {{code: string, text: string, data: any, today: string, extraDeadlines?: any[]}} o
 * @returns {{text: string, retry: boolean}}
 */
export function fallbackReply({ code, text, data, today, extraDeadlines = [] }) {
  const lines = [`Assistant unavailable (${String(code).split(':')[0]}): ${reasonText(code)}. Nothing was changed.`];
  const t = String(text).toLowerCase();
  if (/\b(tomorrow|today|timetable|schedule)\b/.test(t)) {
    const date = /\btomorrow\b/.test(t) ? addDays(today, 1) : today;
    const day = timetableDay(data, date);
    lines.push('', `From the timetable file, ${date}:`);
    if (!day.entries.length) lines.push('- nothing scheduled');
    for (const e of day.entries) lines.push(`- ${e.start}-${e.end} ${e.kind} ${e.group ?? ''} ${e.room}`.replace(/\s+/g, ' ').trim());
  } else if (/\b(deadline|deadlines|due)\b/.test(t)) {
    lines.push('', 'From the deadlines file, next 14 days:');
    const list = deadlinesUpcoming(data, { today, days: 14, extra: extraDeadlines });
    if (!list.length) lines.push('- none');
    for (const d of list) lines.push(`- ${d.due} ${d.title}${d.group_id ? ` (${d.group_id})` : ''}`);
  }
  const retry = !['DAILY_CAP', 'PRIVACY_BRIDGE'].includes(String(code).split(':')[0]);
  return { text: lines.join('\n'), retry };
}
