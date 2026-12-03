import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runAlert } from '../src/alert.js';
import { createOutbox } from '../src/outbox.js';
import { createQuiet } from '../src/quiet.js';
import { nullLogger } from '../src/log.js';
import { tmpDir } from './helpers.js';

const W = { weekdays: [1, 2, 3, 4, 5], start: '08:00', end: '20:00', holidays: [] };

function setup(t, iso) {
  const dir = tmpDir(t);
  const c = { t: Date.parse(iso) };
  const clock = () => c.t;
  const sent = [];
  const quiet = createQuiet(W, { timeZone: 'Europe/Madrid', stateDir: dir, clock });
  const outbox = createOutbox({ dir: path.join(dir, 'outbox'), quiet, clock, log: nullLogger, send: async (text) => void sent.push(text) });
  const alert = (unit, result = 'exit-code') => runAlert({ unit, result, stateDir: dir, timeZone: 'Europe/Madrid', minIntervalHours: 6, clock, outbox, log: nullLogger });
  return { c, sent, outbox, alert };
}

test('metadata only, and at most once per unit per 6 hours', async (t) => {
  const { c, sent, alert } = setup(t, '2026-12-03T09:00:00Z');
  assert.equal(await alert('backup.service'), 'sent');
  assert.equal(sent[0], 'Failed: backup.service (exit-code) at 2026-12-03 10:00 Europe/Madrid. Check the journal on the host.');
  c.t += 3600_000;
  assert.equal(await alert('backup.service'), 'rate_limited');
  assert.equal(await alert('other.service'), 'sent', 'limits are per unit');
  c.t += 6 * 3600_000;
  assert.equal(await alert('backup.service'), 'deduped', 'same unit, same local day');
  c.t += 24 * 3600_000;
  assert.equal(await alert('backup.service', 'timeout'), 'sent');
  assert.equal(sent.length, 3);
});

test('quiet hours queue the alert; flush sends it when the window opens', async (t) => {
  const { c, sent, outbox, alert } = setup(t, '2026-12-03T22:00:00Z'); // 23:00 local
  assert.equal(await alert('nightly.timer'), 'queued');
  assert.equal(sent.length, 0);
  assert.equal(outbox.size(), 1);
  assert.equal(await outbox.flush(), 0, 'still quiet');
  c.t = Date.parse('2026-12-04T07:30:00Z');
  assert.equal(await outbox.flush(), 1);
  assert.match(sent[0], /^\(queued\) Failed: nightly.timer/);
  assert.equal(outbox.size(), 0);
});

test('unit names are validated; unknown results are normalised', async (t) => {
  const { sent, alert } = setup(t, '2026-12-03T09:00:00Z');
  await assert.rejects(alert('bad unit; rm -rf /'), { code: 'BAD_UNIT' });
  await alert('x.service', 'Injected <b>text</b>');
  assert.match(sent[0], /\(unknown\)/);
});

test('outbox dedupes queued messages by key and keeps order on send failure', async (t) => {
  const dir = tmpDir(t);
  const c = { t: Date.parse('2026-12-03T22:00:00Z') };
  const quiet = createQuiet(W, { timeZone: 'Europe/Madrid', stateDir: dir, clock: () => c.t });
  let fail = true;
  const sent = [];
  const ob = createOutbox({ dir: path.join(dir, 'o'), quiet, clock: () => c.t, log: nullLogger, send: async (x) => { if (fail) throw new Error('down'); sent.push(x); } });
  assert.equal(await ob.notify({ text: 'a', key: 'k1' }), 'queued');
  assert.equal(await ob.notify({ text: 'a again', key: 'k1' }), 'duplicate');
  c.t += 1;
  await ob.notify({ text: 'b', key: 'k2' });
  c.t = Date.parse('2026-12-04T08:00:00Z');
  assert.equal(await ob.flush(), 0);
  fail = false;
  assert.equal(await ob.flush(), 2);
  assert.deepEqual(sent, ['(queued) a', '(queued) b']);
});
