import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuiet, zonedParts, zonedToUtc } from '../src/quiet.js';
import { tmpDir } from './helpers.js';

const TZ = 'Europe/Madrid';
const W = { weekdays: [1, 2, 3, 4, 5], start: '08:00', end: '20:00', holidays: ['2026-12-08'] };
const at = (iso) => Date.parse(iso);

function quiet(t, iso) {
  const c = { t: at(iso) };
  return { q: createQuiet(W, { timeZone: TZ, stateDir: tmpDir(t), clock: () => c.t }), c };
}

test('window: weekdays 08:00-20:00 local, closed on holidays and weekends', (t) => {
  const { q } = quiet(t, '2026-12-03T09:00:00Z');
  assert.equal(q.isOpen(at('2026-12-03T06:59:00Z')), false); // 07:59 Madrid
  assert.equal(q.isOpen(at('2026-12-03T07:00:00Z')), true); // 08:00
  assert.equal(q.isOpen(at('2026-12-03T18:59:00Z')), true); // 19:59
  assert.equal(q.isOpen(at('2026-12-03T19:00:00Z')), false); // 20:00
  assert.equal(q.isOpen(at('2026-12-05T10:00:00Z')), false); // Saturday
  assert.equal(q.isOpen(at('2026-12-08T10:00:00Z')), false); // holiday
});

test('DST: the window follows local time across both transitions', (t) => {
  const { q } = quiet(t, '2026-03-27T09:00:00Z');
  // Monday 30 March 2026 is CEST (UTC+2): 08:00 local = 06:00 UTC.
  assert.equal(q.isOpen(at('2026-03-30T06:00:00Z')), true);
  assert.equal(q.isOpen(at('2026-03-30T05:59:00Z')), false);
  // Monday 26 October 2026 is CET (UTC+1): 08:00 local = 07:00 UTC.
  assert.equal(q.isOpen(at('2026-10-26T06:30:00Z')), false);
  assert.equal(q.isOpen(at('2026-10-26T07:00:00Z')), true);
  assert.equal(zonedToUtc('2026-03-29', '08:00', TZ), at('2026-03-29T06:00:00Z'));
  assert.equal(zonedToUtc('2026-10-25', '08:00', TZ), at('2026-10-25T07:00:00Z'));
  assert.equal(zonedToUtc('2026-10-25', '02:30', TZ), at('2026-10-25T00:30:00Z'), 'overlap: first occurrence');
  assert.equal(zonedParts(zonedToUtc('2026-03-29', '02:30', TZ), TZ).hm, '03:30', 'gap: shifted forward');
});

test('/quiet 3h, until monday, off, and bad input', (t) => {
  const { q } = quiet(t, '2026-12-03T09:00:00Z'); // Thursday 10:00
  assert.equal(q.isOpen(), true);
  assert.match(q.command('3h'), /Muted until 2026-12-03 13:00/);
  assert.equal(q.isOpen(), false);
  assert.equal(q.nextOpen(), at('2026-12-03T12:00:00Z'));
  assert.match(q.command('until monday'), /Muted until 2026-12-07 08:00/);
  assert.equal(q.nextOpen(), at('2026-12-07T07:00:00Z'));
  assert.match(q.command('until tomorrow'), /2026-12-04 08:00/);
  assert.match(q.command('off'), /removed/);
  assert.equal(q.isOpen(), true);
  assert.match(q.command('forever'), /Usage/);
  assert.match(q.command('999h'), /between/);
  assert.match(q.command(''), /Window open/);
});

test('nextOpen skips the weekend and the holiday', (t) => {
  const { q } = quiet(t, '2026-12-04T20:00:00Z'); // Friday 21:00
  assert.equal(q.nextOpen(), at('2026-12-07T07:00:00Z')); // Monday 08:00
  assert.equal(q.nextOpen(at('2026-12-07T20:00:00Z')), at('2026-12-09T07:00:00Z')); // Tue 8 is a holiday
  assert.match(q.status(at('2026-12-05T10:00:00Z')), /Quiet: alerts are queued/);
});

test('mute survives a restart', (t) => {
  const dir = tmpDir(t);
  const clock = () => at('2026-12-03T09:00:00Z');
  createQuiet(W, { timeZone: TZ, stateDir: dir, clock }).command('2h');
  assert.equal(createQuiet(W, { timeZone: TZ, stateDir: dir, clock }).isOpen(), false);
});
