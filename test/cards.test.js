import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCardStore } from '../src/cards/store.js';
import { renderCard, callbackData, parseCallbackData } from '../src/cards/render.js';
import { openLedger } from '../src/cards/ledger.js';
import { createCardService } from '../src/cards/service.js';
import { createExecutors } from '../src/executors/index.js';
import { validateProposal, idempotencyKey, canonicalJson, cleanText } from '../src/proposals.js';
import { loadData } from '../src/data.js';
import { tmpDir, recordingApi, ROOT_DIR, clockAt } from './helpers.js';

const data = loadData(path.join(ROOT_DIR, 'data'));
const ctx = { data, today: '2026-12-03' };
const base = { type: 'note', payload: { text: 'x', date: '2026-12-03' }, key: 'k'.repeat(64), tainted: false, reasons: [], chat_id: 1, auto: false };

test('lifecycle: pending -> executing -> done, and terminal states do not move', (t) => {
  const s = createCardStore({ file: path.join(tmpDir(t), 'c.json'), ttlMs: 1000 });
  const c = s.create(base);
  assert.equal(c.state, 'pending');
  assert.equal(s.transition(c.id, ['pending'], 'executing').ok, true);
  assert.equal(s.transition(c.id, ['executing'], 'done').ok, true);
  assert.deepEqual(s.transition(c.id, ['pending'], 'rejected'), { ok: false, card: s.get(c.id), reason: 'done' });
  assert.equal(s.transition('ffffffff', ['pending'], 'done').reason, 'not_found');
});

test('TTL: an expired card cannot be claimed and expireDue reports it', (t) => {
  const { c: clk, now } = clockAt('2026-12-03T09:00:00Z');
  const s = createCardStore({ file: path.join(tmpDir(t), 'c.json'), ttlMs: 24 * 3600_000, clock: now });
  const a = s.create(base);
  const b = s.create(base);
  clk.t += 24 * 3600_000;
  assert.equal(s.transition(a.id, ['pending'], 'executing').reason, 'expired');
  assert.deepEqual(s.expireDue().map((x) => x.id), [b.id]);
  assert.equal(s.get(b.id).state, 'expired');
});

test('state survives a reload and purge drops old terminal cards only', (t) => {
  const file = path.join(tmpDir(t), 'c.json');
  const { c: clk, now } = clockAt('2026-12-03T09:00:00Z');
  const s = createCardStore({ file, ttlMs: 1e9, clock: now });
  const done = s.create(base);
  const pending = s.create(base);
  s.transition(done.id, ['pending'], 'rejected');
  const again = createCardStore({ file, ttlMs: 1e9, clock: now });
  assert.equal(again.get(done.id).state, 'rejected');
  clk.t += 31 * 86400_000;
  assert.equal(again.purge(30 * 86400_000), 1);
  assert.ok(again.get(pending.id));
});

test('callback_data stays within 64 bytes and parses back; junk is refused', () => {
  const d = callbackData('a1b2c3d4', 'a');
  assert.ok(Buffer.byteLength(d) <= 64);
  assert.deepEqual(parseCallbackData(d), { id: 'a1b2c3d4', action: 'approve' });
  for (const bad of ['c:a1b2c3d4:x', 'c:../../:a', 'c:A1B2C3D4:a', '', 'q:a1b2c3d4']) assert.equal(parseCallbackData(bad), null);
  assert.throws(() => callbackData('a'.repeat(80), 'a'));
});

test('render: buttons only while actionable; tainted cards carry a warning; every button fits', () => {
  const card = { ...base, id: 'a1b2c3d4', state: 'pending', created_at: 0, updated_at: 0, expires_at: Date.parse('2026-12-04T09:00:00Z'), message_id: null };
  const v = renderCard(card, { timeZone: 'Europe/Madrid' });
  assert.equal(v.reply_markup.inline_keyboard[0].length, 3);
  assert.match(v.text, /expires 2026-12-04 10:00/);
  for (const b of v.reply_markup.inline_keyboard.flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
  assert.match(renderCard({ ...card, tainted: true, reasons: ['forwarded message'] }, { timeZone: 'UTC' }).text, /WARNING: built from third-party text/);
  assert.equal(renderCard({ ...card, state: 'done' }, { timeZone: 'UTC' }).reply_markup.inline_keyboard.length, 0);
  assert.match(renderCard({ ...card, state: 'error', error: 'EIO' }, { timeZone: 'UTC' }).reply_markup.inline_keyboard[0][0].text, /Retry/);
});

test('guards: proposals are validated by code', () => {
  assert.deepEqual(validateProposal('deadline', { title: ' Report ', due: '2026-12-18', group_id: 'TECH-1A' }, ctx), { title: 'Report', due: '2026-12-18', group_id: 'TECH-1A' });
  const bad = [
    ['deadline', { title: 'x', due: '2026-12-01' }, /past/],
    ['deadline', { title: 'x', due: '2026-02-30' }, /YYYY-MM-DD/],
    ['deadline', { title: 'x', due: '2026-12-18', group_id: 'NOPE-9' }, /unknown group/],
    ['deadline', { title: 'x'.repeat(121), due: '2026-12-18' }, /longer/],
    ['note', { text: '   ' }, /empty/],
    ['note', { text: 'x', date: '2027-03-01' }, /within 30 days/],
    ['reply_draft', { to_code: 'someone@example.com', body: 'hi' }, /unknown contact/],
    ['send_email', {}, /unknown proposal type/],
    ['note', null, /object/],
  ];
  for (const [type, args, re] of bad) assert.throws(() => validateProposal(type, args, ctx), re);
});

test('idempotency key is stable under key order and changes with content', () => {
  assert.equal(canonicalJson({ b: 1, a: [1, { d: 2, c: 3 }] }), '{"a":[1,{"c":3,"d":2}],"b":1}');
  assert.equal(idempotencyKey('note', { a: 1, b: 2 }), idempotencyKey('note', { b: 2, a: 1 }));
  assert.notEqual(idempotencyKey('note', { a: 1 }), idempotencyKey('deadline', { a: 1 }));
  assert.equal(cleanText('a\u0000b‮c\n'), 'abc');
});

function service(t, clock = clockAt('2026-12-03T09:00:00Z').now) {
  const dir = tmpDir(t);
  const api = recordingApi();
  const tg = {
    send: (chat, text, markup) => api.call('sendMessage', { chat_id: chat, text, reply_markup: markup }),
    edit: (chat, id, text, markup) => api.call('editMessageText', { chat_id: chat, message_id: id, text, reply_markup: markup }),
    answer: (id, text) => api.call('answerCallbackQuery', { callback_query_id: id, text }),
  };
  const store = createCardStore({ file: path.join(dir, 'c.json'), ttlMs: 24 * 3600_000, clock });
  const svc = createCardService({
    store, tg, ledger: openLedger(path.join(dir, 'l.jsonl')), executors: createExecutors({ sinksDir: path.join(dir, 's') }),
    autonomy: {}, timeZone: 'UTC', log: { warn() {}, error() {} }, proposalContext: () => ctx,
  });
  return { svc, store, api };
}

test('edit: new card supersedes the old one; invalid edit asks again; /cancel keeps the card', async (t) => {
  const { svc, store, api } = service(t);
  const { card } = await svc.propose({ type: 'note', payload: { text: 'old', date: '2026-12-03' }, tainted: true, reasons: ['forwarded message'], chatId: 1 });
  await svc.handleCallback({ id: '1', data: `c:${card.id}:e` });
  assert.equal(svc.hasPendingEdit(1), true);
  await svc.applyEdit(1, '   ');
  assert.match(api.calls.at(-1).params.text, /Not valid: text is empty/);
  const created = await svc.applyEdit(1, 'new text');
  assert.equal(store.get(card.id).state, 'superseded');
  assert.equal(created.card.payload.text, 'new text');
  assert.equal(created.card.tainted, true, 'taint is inherited by the edited card');
  const second = await svc.propose({ type: 'note', payload: { text: 'keep', date: '2026-12-03' }, tainted: false, reasons: [], chatId: 1 });
  await svc.handleCallback({ id: '2', data: `c:${second.card.id}:e` });
  await svc.applyEdit(1, '/cancel');
  assert.equal(store.get(second.card.id).state, 'pending');
});

test('reject and unknown buttons', async (t) => {
  const { svc, store } = service(t);
  const { card } = await svc.propose({ type: 'note', payload: { text: 'x', date: '2026-12-03' }, tainted: false, reasons: [], chatId: 1 });
  assert.match(await svc.handleCallback({ id: '1', data: `c:${card.id}:r` }), /Rejected/);
  assert.equal(store.get(card.id).state, 'rejected');
  assert.match(await svc.handleCallback({ id: '2', data: `c:${card.id}:a` }), /rejected/);
  assert.equal(await svc.handleCallback({ id: '3', data: 'c:00000000:a' }), true);
});

test('ledger survives a torn last line and keeps committed keys', (t) => {
  const file = path.join(tmpDir(t), 'l.jsonl');
  const l = openLedger(file);
  l.append({ key: 'k1', card_id: 'c', phase: 'start' });
  l.append({ key: 'k1', card_id: 'c', phase: 'commit' });
  fs.appendFileSync(file, '{"key":"k2","pha');
  const again = openLedger(file);
  assert.equal(again.isCommitted('k1'), true);
  assert.equal(again.isCommitted('k2'), false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
