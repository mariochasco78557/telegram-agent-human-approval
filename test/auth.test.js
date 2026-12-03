import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuth } from '../src/auth.js';
import { createRouter, isForwarded } from '../src/router.js';
import { nullLogger } from '../src/log.js';
import { OWNER } from './helpers.js';

const msg = (over = {}) => ({ update_id: 1, message: { message_id: 1, from: { id: OWNER.user_id }, chat: { id: OWNER.chat_id, type: 'private' }, text: 'hi', ...over } });

test('only the owner, in a private chat, passes', () => {
  const auth = createAuth({ owner: OWNER, log: nullLogger });
  assert.equal(auth.check(msg()).ok, true);
  assert.equal(auth.check(msg({ from: { id: 5 } })).ok, false, 'other user in the owner chat');
  assert.equal(auth.check(msg({ chat: { id: 5, type: 'private' } })).ok, false, 'owner id in another chat');
  assert.equal(auth.check(msg({ chat: { id: OWNER.chat_id, type: 'group' } })).ok, false, 'group chat');
  assert.equal(auth.check({ update_id: 2, edited_message: {} }).ok, false);
  assert.equal(auth.check({ callback_query: { from: { id: 5 }, message: { chat: { id: OWNER.chat_id, type: 'private' } } } }).ok, false);
  assert.equal(auth.ignored, 5);
});

test('router: unknown senders never reach commands, cards or the model', async () => {
  const hits = [];
  const route = createRouter({
    auth: createAuth({ owner: OWNER, log: nullLogger }),
    cards: { handleCallback: async () => hits.push('card'), hasPendingEdit: () => false, applyEdit: async () => hits.push('edit') },
    commands: { help: async () => hits.push('help'), status: async () => hits.push('status') },
    agent: { dispatch: () => hits.push('model'), retry: async () => hits.push('retry') },
    send: async () => hits.push('send'),
  });
  assert.equal(await route(msg({ from: { id: 9 } })), 'ignored');
  assert.equal(await route({ callback_query: { id: '1', data: 'c:a1b2c3d4:a', from: { id: 9 }, message: { chat: { id: 9, type: 'private' } } } }), 'ignored');
  assert.deepEqual(hits, []);
  assert.equal(await route(msg({ text: '/status' })), 'command');
  assert.equal(await route(msg({ text: '/nope' })), 'command');
  assert.equal(await route(msg({ text: 'question' })), 'agent');
  assert.equal(await route(msg({ text: undefined, photo: [] })), 'unsupported');
  assert.equal(await route({ callback_query: { id: '1', data: 'q:a1b2c3d4', from: { id: OWNER.user_id }, message: { chat: { id: OWNER.chat_id, type: 'private' } } } }), 'retry');
  assert.deepEqual(hits, ['status', 'help', 'model', 'send', 'retry']);
});

test('forwarded messages are detected in every Bot API shape', () => {
  assert.equal(isForwarded({ forward_origin: { type: 'user' } }), true);
  assert.equal(isForwarded({ forward_from: { id: 1 } }), true);
  assert.equal(isForwarded({ forward_sender_name: 'x' }), true);
  assert.equal(isForwarded({ text: 'plain' }), false);
});
