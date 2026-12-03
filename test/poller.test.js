import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { createPoller } from '../src/telegram/poller.js';
import { nullLogger } from '../src/log.js';
import { tmpDir } from './helpers.js';

function api(script) {
  let i = 0;
  return {
    calls: [],
    async call(method, params) {
      this.calls.push({ method, params });
      if (method === 'getWebhookInfo') return { url: '' };
      const step = script[Math.min(i++, script.length - 1)];
      if (step instanceof Error) throw step;
      return step;
    },
  };
}
const err = (code) => Object.assign(new Error(String(code)), { code });

test('handles updates in order and persists the offset', async (t) => {
  const dir = tmpDir(t);
  const seen = [];
  const a = api([[{ update_id: 7 }, { update_id: 8 }], []]);
  const p = createPoller({ api: a, stateDir: dir, pollTimeoutS: 0, onUpdate: async (u) => void seen.push(u.update_id), log: nullLogger });
  await p.pollOnce();
  assert.deepEqual(seen, [7, 8]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'offset.json'), 'utf8')), { offset: 9 });
  const again = createPoller({ api: a, stateDir: dir, pollTimeoutS: 0, onUpdate: async () => {}, log: nullLogger });
  assert.equal(again.offset, 9);
});

test('a failing handler does not block later updates', async (t) => {
  const seen = [];
  const a = api([[{ update_id: 1 }, { update_id: 2 }]]);
  const p = createPoller({
    api: a, stateDir: tmpDir(t), pollTimeoutS: 0, log: nullLogger,
    onUpdate: async (u) => {
      if (u.update_id === 1) throw new Error('bad');
      seen.push(u.update_id);
    },
  });
  await p.pollOnce();
  assert.deepEqual(seen, [2]);
});

test('refuses to start when a webhook is set', async (t) => {
  const a = { call: async () => ({ url: 'https://example.invalid/hook' }) };
  const p = createPoller({ api: a, stateDir: tmpDir(t), pollTimeoutS: 0, onUpdate: async () => {}, log: nullLogger });
  await assert.rejects(p.run(), { code: 'WEBHOOK_SET' });
});

test('409 (another consumer) and 401 are fatal; other errors back off', async (t) => {
  const slept = [];
  const mk = (script) => createPoller({ api: api(script), stateDir: tmpDir(t), pollTimeoutS: 0, onUpdate: async () => {}, log: nullLogger, sleep: async (ms) => void slept.push(ms) });
  await assert.rejects(mk([err('NETWORK'), err('TIMEOUT'), err(409)]).run(), { code: 'CONFLICT' });
  assert.deepEqual(slept, [1000, 2000]);
  await assert.rejects(mk([err(401)]).run(), { code: 'UNAUTHORIZED' });
});

test('stop() ends the loop', async (t) => {
  let p;
  const a = { call: async (m) => (m === 'getWebhookInfo' ? { url: '' } : (p.stop(), [])) };
  p = createPoller({ api: a, stateDir: tmpDir(t), pollTimeoutS: 0, onUpdate: async () => {}, log: nullLogger });
  await p.run();
});
