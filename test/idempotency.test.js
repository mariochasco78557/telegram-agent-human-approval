// Exactly-once effect: double taps, concurrent callbacks, and a crash between ledger start and commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createCardStore } from '../src/cards/store.js';
import { openLedger } from '../src/cards/ledger.js';
import { createCardService, SimulatedCrash } from '../src/cards/service.js';
import { createExecutors } from '../src/executors/index.js';
import { loadData } from '../src/data.js';
import { sinkCounts } from '../mock/scenario-runner.js';
import { tmpDir, recordingApi, ROOT_DIR, clockAt } from './helpers.js';

const data = loadData(path.join(ROOT_DIR, 'data'));

/** Build a service over `dir`. Calling it again on the same dir simulates a process restart. */
function boot(dir, { faults = {}, autonomy = {}, clock = clockAt('2026-12-03T09:00:00Z').now } = {}) {
  const api = recordingApi();
  const tg = {
    send: (chat, text, markup) => api.call('sendMessage', { chat_id: chat, text, reply_markup: markup }),
    edit: (chat, id, text, markup) => api.call('editMessageText', { chat_id: chat, message_id: id, text, reply_markup: markup }),
    answer: (id, text) => api.call('answerCallbackQuery', { callback_query_id: id, text }),
  };
  const store = createCardStore({ file: path.join(dir, 'cards.json'), ttlMs: 24 * 3600_000, clock });
  const ledger = openLedger(path.join(dir, 'ledger.jsonl'), { clock });
  const executors = createExecutors({ sinksDir: path.join(dir, 'sinks') });
  const svc = createCardService({
    store, ledger, executors, tg, faults, autonomy, timeZone: 'Europe/Madrid', log: { warn() {}, error() {} },
    proposalContext: () => ({ data, today: '2026-12-03' }),
  });
  return { svc, store, ledger, api };
}
const DEADLINE = { title: 'Robot arm report', due: '2026-12-18', group_id: 'ROBOTICS-2' };
const propose = (svc, payload = DEADLINE, extra = {}) => svc.propose({ type: 'deadline', payload, tainted: false, reasons: [], chatId: 1, ...extra });
const cq = (id, a) => ({ id: 'q' + Math.random(), data: `c:${id}:${a}` });

test('double tap: two approvals in a row write once; the second is told "already done"', async (t) => {
  const dir = tmpDir(t);
  const { svc, ledger } = boot(dir);
  const { card } = await propose(svc);
  assert.match(await svc.handleCallback(cq(card.id, 'a')), /Approved/);
  assert.match(await svc.handleCallback(cq(card.id, 'a')), /Already done/);
  assert.equal(sinkCounts(path.join(dir, 'sinks')).deadlines, 1);
  assert.deepEqual(ledger.stats(card.key), { started: 1, committed: 1 });
});

test('concurrent callbacks: only one claims the card', async (t) => {
  const dir = tmpDir(t);
  const { svc } = boot(dir);
  const { card } = await propose(svc);
  const outcomes = await Promise.all([1, 2, 3, 4, 5].map(() => svc.approve(card.id)));
  assert.equal(outcomes.filter((o) => o === 'approved').length, 1);
  assert.ok(outcomes.filter((o) => o !== 'approved').every((o) => o === 'executing' || o === 'done'));
  assert.equal(sinkCounts(path.join(dir, 'sinks')).deadlines, 1);
});

test('crash after the sink write and before commit: one write after restart and re-approval', async (t) => {
  const dir = tmpDir(t);
  const first = boot(dir, { faults: { crashAfterSink: true } });
  const { card } = await propose(first.svc);
  await assert.rejects(first.svc.approve(card.id), SimulatedCrash);
  assert.equal(first.store.get(card.id).state, 'executing');
  assert.equal(sinkCounts(path.join(dir, 'sinks')).deadlines, 1);

  const second = boot(dir); // restart: fresh objects over the same files
  await second.svc.recover();
  assert.equal(second.store.get(card.id).state, 'pending');
  assert.ok(second.api.calls.some((c) => c.method === 'editMessageText' && /interrupted by a restart/.test(c.params.text)));
  assert.equal(await second.svc.approve(card.id), 'approved');
  assert.equal(sinkCounts(path.join(dir, 'sinks')).deadlines, 1);
  assert.deepEqual(second.ledger.stats(card.key), { started: 2, committed: 1 });
});

test('crash before the sink write: the replay writes exactly once', async (t) => {
  const dir = tmpDir(t);
  const first = boot(dir);
  const { card } = await propose(first.svc);
  first.store.transition(card.id, ['pending'], 'executing'); // claimed, then the process died
  const second = boot(dir);
  await second.svc.recover();
  assert.equal(await second.svc.approve(card.id), 'approved');
  assert.equal(sinkCounts(path.join(dir, 'sinks')).deadlines, 1);
});

test('two cards with the same payload share the key: the second becomes done without a new write', async (t) => {
  const dir = tmpDir(t);
  const { svc, store } = boot(dir);
  const a = (await propose(svc)).card;
  const b = (await propose(svc)).card;
  assert.equal(a.key, b.key);
  await svc.approve(a.id);
  assert.equal(await svc.approve(b.id), 'approved');
  assert.match(store.get(b.id).result, /Already applied earlier/);
  assert.equal(sinkCounts(path.join(dir, 'sinks')).deadlines, 1);
});

test('every executor is idempotent on replay', async (t) => {
  const dir = tmpDir(t);
  const ex = createExecutors({ sinksDir: path.join(dir, 'sinks') });
  for (const [type, payload] of [
    ['note', { text: 'Bring the sensor kit', date: '2026-12-03' }],
    ['deadline', DEADLINE],
    ['reply_draft', { to_code: 'PARENT_B12', body: 'Thanks, noted.' }],
  ]) {
    const key = type.padEnd(64, '0');
    assert.doesNotMatch(await ex.run(type, payload, key), /already applied/);
    assert.match(await ex.run(type, payload, key), /already applied/);
  }
  assert.deepEqual(sinkCounts(path.join(dir, 'sinks')), { notes: 1, deadlines: 1, drafts: 1 });
});

test('executor failure -> error state, nothing committed, retry works', async (t) => {
  const dir = tmpDir(t);
  const { svc, store, ledger } = boot(dir);
  const { card } = await propose(svc);
  store.get(card.id).type = 'unknown_type'; // in-memory corruption to force a failure
  assert.equal(await svc.approve(card.id), 'error');
  assert.equal(store.get(card.id).state, 'error');
  assert.equal(ledger.isCommitted(card.key), false);
  store.get(card.id).type = 'deadline';
  assert.match(await svc.handleCallback(cq(card.id, 't')), /Approved/);
  assert.equal(ledger.isCommitted(card.key), true);
});

test('autonomy runs clean proposals on their own but never tainted ones', async (t) => {
  const dir = tmpDir(t);
  const { svc, store } = boot(dir, { autonomy: { deadline: 'auto' } });
  const clean = await propose(svc);
  assert.equal(store.get(clean.card.id).state, 'done');
  const tainted = await propose(svc, { ...DEADLINE, title: 'Other' }, { tainted: true, reasons: ['messages_search'] });
  assert.equal(store.get(tainted.card.id).state, 'pending');
  assert.match(tainted.text, /pending approval/);
});
