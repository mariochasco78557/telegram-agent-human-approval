import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig } from '../src/config.js';
import { ROOT_DIR } from '../src/app.js';

export { ROOT_DIR };
export const OWNER = { chat_id: 100000001, user_id: 100000001 };

/** Temporary private directory, removed when the test ends. @param {import('node:test').TestContext} t */
export function tmpDir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

/** @param {Record<string, any>} [over] */
export function testConfig(over = {}) {
  return validateConfig({ owner: OWNER, paths: { data_dir: path.join(ROOT_DIR, 'data') }, ...over }, { baseDir: ROOT_DIR });
}

/** A fake Telegram API that records calls and returns increasing message ids. */
export function recordingApi() {
  const calls = [];
  let id = 1;
  return {
    calls,
    async call(method, params) {
      calls.push({ method, params });
      if (method === 'sendMessage') return { message_id: id++, chat: { id: params.chat_id }, text: params.text };
      if (method === 'editMessageText') return { message_id: params.message_id };
      return true;
    },
  };
}

/** @param {string} dir @param {string} name @param {string} code */
export function writeScript(dir, name, code) {
  const f = path.join(dir, name);
  fs.writeFileSync(f, code);
  return f;
}

export const clockAt = (iso) => {
  const c = { t: Date.parse(iso) };
  return { c, now: () => c.t };
};
