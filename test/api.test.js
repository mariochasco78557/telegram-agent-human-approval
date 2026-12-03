import test from 'node:test';
import assert from 'node:assert/strict';
import { createTelegramApi, chunkText, ALLOWED_METHODS } from '../src/telegram/api.js';
import { createLogger, scrub, registerSecret } from '../src/log.js';

// Built at runtime so the repository never contains a token-shaped literal.
const FAKE_TOKEN = ['1234', '56789'].join('') + ':' + 'AAF'.padEnd(35, 'x');
const res = (status, body) => ({ status, json: async () => body });

test('only allowlisted methods can be called', async () => {
  const api = createTelegramApi({ token: FAKE_TOKEN, baseUrl: 'http://x', fetchImpl: async () => res(200, { ok: true, result: 1 }) });
  for (const m of ['deleteWebhook', 'sendDocument', 'setMyCommands', 'banChatMember', 'forwardMessage']) {
    await assert.rejects(api.call(m), { code: 'METHOD_NOT_ALLOWED' });
  }
  assert.ok(!ALLOWED_METHODS.includes('deleteWebhook'));
  assert.equal(await api.call('getMe'), 1);
});

test('429 waits retry_after once, then succeeds', async () => {
  const slept = [];
  let n = 0;
  const api = createTelegramApi({
    token: FAKE_TOKEN,
    baseUrl: 'http://x',
    sleep: async (ms) => void slept.push(ms),
    fetchImpl: async () => (n++ === 0 ? res(429, { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 3 } }) : res(200, { ok: true, result: 'ok' })),
  });
  assert.equal(await api.call('sendMessage', { chat_id: 1, text: 'x' }), 'ok');
  assert.deepEqual(slept, [3000]);
});

test('errors never contain the token, even when the network error echoes the URL', async () => {
  const api = createTelegramApi({
    token: FAKE_TOKEN,
    baseUrl: 'http://x',
    fetchImpl: async (url) => {
      throw new Error(`connect failed for ${url}`);
    },
  });
  await assert.rejects(api.call('getMe'), (e) => e.code === 'NETWORK' && !e.message.includes(FAKE_TOKEN));
  const bad = createTelegramApi({ token: FAKE_TOKEN, baseUrl: 'http://x', fetchImpl: async () => res(400, { ok: false, error_code: 400, description: `bad ${FAKE_TOKEN}` }) });
  await assert.rejects(bad.call('getMe'), (e) => e.code === 400 && !e.message.includes(FAKE_TOKEN));
});

test('timeouts and aborts are labelled', async () => {
  // AbortSignal.timeout() timers are unref'd; a real fetch keeps the loop alive with its socket.
  const keepAlive = setInterval(() => {}, 1000);
  const hang = (url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(signal.reason)));
  const api = createTelegramApi({ token: FAKE_TOKEN, baseUrl: 'http://x', fetchImpl: /** @type {any} */ (hang) });
  await assert.rejects(api.call('getMe', {}, { timeoutMs: 20 }), { code: 'TIMEOUT' });
  const ac = new AbortController();
  const p = api.call('getUpdates', {}, { timeoutMs: 5000, signal: ac.signal });
  ac.abort();
  await assert.rejects(p, { code: 'ABORTED' });
  clearInterval(keepAlive);
});

test('a malformed token is refused up front', () => {
  assert.throws(() => createTelegramApi({ token: 'not-a-token', baseUrl: 'http://x' }), { code: 'BAD_TOKEN' });
});

test('log scrubber: token never appears in logs; content is reduced to a length', () => {
  const lines = [];
  const log = createLogger({ write: (l) => lines.push(l) });
  log.error('boom', { url: `https://api.telegram.org/bot${FAKE_TOKEN}/getMe`, detail: `token=${FAKE_TOKEN}`, text: 'private message' });
  const out = lines.join('');
  assert.ok(!out.includes(FAKE_TOKEN));
  assert.ok(!out.includes('private message'));
  assert.match(out, /"text":\{"chars":15\}/);
  registerSecret('custom-secret-value');
  assert.equal(scrub('x custom-secret-value y'), 'x <redacted> y');
  assert.equal(log.count('a'), 1);
});

test('chunkText splits long answers under the Telegram limit', () => {
  const parts = chunkText('line\n'.repeat(2000), 4000);
  assert.ok(parts.length >= 3);
  assert.ok(parts.every((p) => p.length <= 4000));
  assert.deepEqual(chunkText(''), ['']);
});
