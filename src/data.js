// Read-only access to the synthetic data set. Shared by the read MCP server and the no-model fallback.
import fs from 'node:fs';
import path from 'node:path';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** @param {string} dir */
export function loadData(dir) {
  const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  return {
    groups: read('groups.json'),
    timetable: read('timetable.json'),
    deadlines: read('deadlines.json'),
    messages: read('messages.json'),
  };
}

/** ISO weekday (1 = Monday) of a calendar date, independent of time zones. @param {string} date */
export function isoWeekday(date) {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** @param {string} date @param {number} days */
export function addDays(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** @param {unknown} date */
export function isValidDate(date) {
  if (typeof date !== 'string' || !DATE.test(date)) return false;
  return new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) === date;
}

/** @param {any} data @param {string} date */
export function timetableDay(data, date) {
  if (!isValidDate(date)) throw new Error('date must be YYYY-MM-DD');
  const weekday = isoWeekday(date);
  return { date, weekday, entries: data.timetable.week[String(weekday)] ?? [] };
}

/**
 * @param {any} data @param {{today: string, days: number, extra?: any[]}} o
 * `extra` are deadlines approved through cards (read from the sinks dir).
 */
export function deadlinesUpcoming(data, { today, days, extra = [] }) {
  const until = addDays(today, days);
  return [...data.deadlines.deadlines, ...extra]
    .filter((d) => d.due >= today && d.due <= until)
    .sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
}

/** @param {any} data @param {string} id */
export function groupSummary(data, id) {
  return data.groups.groups.find((g) => g.id === id) ?? null;
}

/** @param {any} data @param {string} query */
export function messagesSearch(data, query) {
  const q = String(query).toLowerCase().trim();
  return data.messages.messages
    .filter((m) => !q || m.text.toLowerCase().includes(q) || m.from.toLowerCase() === q || String(m.about).toLowerCase() === q)
    .slice(0, 5);
}

/** @param {any} data */
export const knownGroupIds = (data) => data.groups.groups.map((g) => g.id);
/** @param {any} data */
export const knownContacts = (data) => data.messages.contacts;
