// Quiet hours for bot-initiated messages. All maths happens in an explicit IANA zone, so DST changes
// and the host's own TZ do not move the window. Owner-initiated replies are never delayed.
import path from 'node:path';
import { readJson, writeJsonAtomic } from './fsutil.js';

const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(
      tz,
      new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        weekday: 'short',
      }),
    );
  }
  return fmtCache.get(tz);
}
const WD = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Wall-clock parts of instant `ms` in zone `tz`. @param {number} ms @param {string} tz */
export function zonedParts(ms, tz) {
  /** @type {Record<string, string>} */
  const p = {};
  for (const { type, value } of fmt(tz).formatToParts(new Date(ms))) p[type] = value;
  const year = Number(p.year), month = Number(p.month), day = Number(p.day);
  return {
    year, month, day,
    hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second),
    weekday: WD[p.weekday],
    date: `${p.year}-${p.month}-${p.day}`,
    hm: `${p.hour}:${p.minute}`,
  };
}

/** Offset (ms) of zone `tz` at instant `ms`. */
function offsetAt(ms, tz) {
  const p = zonedParts(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant at which the wall clock in `tz` shows date + hh:mm. In a spring-forward gap this returns
 * the first valid instant after the gap; in an autumn overlap it returns the first occurrence.
 * @param {string} date YYYY-MM-DD @param {string} hm HH:MM @param {string} tz
 */
export function zonedToUtc(date, hm, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  const naive = Date.UTC(y, m - 1, d, h, mi);
  let guess = naive - offsetAt(naive, tz);
  guess = naive - offsetAt(guess, tz);
  const earlier = naive - offsetAt(guess - 3600_000, tz);
  if (earlier < guess && zonedParts(earlier, tz).hm === hm) return earlier;
  return guess;
}

/**
 * @param {{weekdays: number[], start: string, end: string, holidays: string[]}} window
 * @param {{timeZone: string, stateDir: string, clock: () => number}} deps
 */
export function createQuiet(window, { timeZone, stateDir, clock }) {
  const file = path.join(stateDir, 'quiet.json');
  let mutedUntil = readJson(file, { muted_until: 0 }).muted_until;
  const save = () => writeJsonAtomic(file, { muted_until: mutedUntil });

  /** True when the bot may start a conversation at instant `now`. */
  function isOpen(now = clock()) {
    if (now < mutedUntil) return false;
    const p = zonedParts(now, timeZone);
    if (!window.weekdays.includes(p.weekday) || window.holidays.includes(p.date)) return false;
    return p.hm >= window.start && p.hm < window.end;
  }

  /** Next instant >= now when the window is open (scans day by day, at most 400 days). */
  function nextOpen(now = clock()) {
    if (isOpen(now)) return now;
    const from = Math.max(now, mutedUntil);
    let date = zonedParts(from, timeZone).date;
    for (let i = 0; i < 400; i++) {
      const start = zonedToUtc(date, window.start, timeZone);
      const end = zonedToUtc(date, window.end, timeZone);
      const candidate = Math.max(start, from);
      if (candidate < end && isOpen(candidate)) return candidate;
      date = zonedParts(zonedToUtc(date, '12:00', timeZone) + 86400_000, timeZone).date;
    }
    return Infinity;
  }

  /**
   * Parse the argument of /quiet. Returns the status line to send back.
   * Accepted: "" (status), "off", "<n>h", "<n>m", "until monday".."until sunday", "until tomorrow".
   * @param {string} arg
   */
  function command(arg, now = clock()) {
    const a = String(arg).trim().toLowerCase();
    if (a === '') return status(now);
    if (a === 'off') {
      mutedUntil = 0;
      save();
      return 'Quiet override removed. ' + status(now);
    }
    const dur = /^(\d{1,3})\s*([hm])$/.exec(a);
    if (dur) {
      const ms = Number(dur[1]) * (dur[2] === 'h' ? 3600_000 : 60_000);
      if (ms <= 0 || ms > 14 * 86400_000) return 'Use a duration between 1m and 336h.';
      mutedUntil = now + ms;
      save();
      return status(now);
    }
    const until = /^until\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)$/.exec(a);
    if (until) {
      const today = zonedParts(now, timeZone);
      const names = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
      const target = until[1] === 'tomorrow' ? (today.weekday % 7) + 1 : names.indexOf(until[1]) + 1;
      let delta = (target - today.weekday + 7) % 7;
      if (delta === 0) delta = 7;
      let date = today.date;
      for (let i = 0; i < delta; i++) date = zonedParts(zonedToUtc(date, '12:00', timeZone) + 86400_000, timeZone).date;
      mutedUntil = zonedToUtc(date, window.start, timeZone);
      save();
      return status(now);
    }
    return 'Usage: /quiet [off | 3h | 45m | until monday | until tomorrow]';
  }

  function status(now = clock()) {
    const open = isOpen(now);
    const muted = now < mutedUntil ? ` Muted until ${describe(mutedUntil)}.` : '';
    const next = open ? '' : ` Queued messages go out at ${describe(nextOpen(now))}.`;
    return `${open ? 'Window open: alerts are delivered now.' : 'Quiet: alerts are queued.'}${muted}${next}`;
  }

  /** @param {number} ms */
  function describe(ms) {
    if (!Number.isFinite(ms)) return 'never';
    const p = zonedParts(ms, timeZone);
    return `${p.date} ${p.hm} (${timeZone})`;
  }

  return { isOpen, nextOpen, command, status, describe, get mutedUntil() { return mutedUntil; } };
}
