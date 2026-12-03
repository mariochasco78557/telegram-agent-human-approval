import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, validateConfig } from '../src/config.js';
import { ensurePrivateDir, acquireLock, resolveInside, writeFileAtomic, assertPrivateFile } from '../src/fsutil.js';
import { ROOT_DIR, OWNER, tmpDir } from './helpers.js';

test('the example config loads and is frozen', () => {
  const c = loadConfig(path.join(ROOT_DIR, 'config.example.json'));
  assert.equal(c.limits.concurrency, 2);
  assert.equal(c.model.name, 'claude-sonnet-5-5');
  assert.ok(Object.isFrozen(c.limits));
  assert.ok(path.isAbsolute(c.paths.data_dir));
});

test('unknown keys, wrong types and bad values are refused', () => {
  const bad = [
    { owner: OWNER, limits: { concurency: 2 } },
    { owner: OWNER, limits: { concurrency: '2' } },
    { owner: { chat_id: 0, user_id: 1 } },
    { owner: OWNER, timezone: 'Mars/Olympus' },
    { owner: OWNER, quiet: { start: '20:00', end: '08:00' } },
    { owner: OWNER, autonomy: { send_email: 'auto' } },
    { owner: OWNER, autonomy: { note: 'yolo' } },
    { owner: OWNER, privacy: { command: 'pseudo serve' } },
    { owner: OWNER, telegram: { api_base: 'https://api.telegram.org/path' } },
  ];
  for (const raw of bad) assert.throws(() => validateConfig(raw), { code: 'CONFIG_INVALID' }, JSON.stringify(raw));
  assert.throws(() => loadConfig('/nonexistent/config.json'), { code: 'CONFIG_INVALID' });
});

test('private dirs and files', (t) => {
  const dir = tmpDir(t);
  const d = path.join(dir, 'state');
  fs.mkdirSync(d, { mode: 0o755 });
  ensurePrivateDir(d);
  assert.equal(fs.statSync(d).mode & 0o777, 0o700);
  const f = path.join(d, 'x.json');
  writeFileAtomic(f, '{}');
  assert.doesNotThrow(() => assertPrivateFile(f));
  fs.chmodSync(f, 0o644);
  assert.throws(() => assertPrivateFile(f), { code: 'INSECURE_PERMS' });
});

test('single-instance lock: a live holder blocks, a stale one is replaced', (t) => {
  const file = path.join(tmpDir(t), 'lock');
  const release = acquireLock(file);
  assert.throws(() => acquireLock(file), { code: 'LOCKED' });
  release();
  fs.writeFileSync(file, '999999999');
  const r2 = acquireLock(file);
  assert.equal(fs.readFileSync(file, 'utf8'), String(process.pid));
  r2();
});

test('resolveInside refuses traversal and symlink escapes', (t) => {
  const root = tmpDir(t);
  assert.ok(resolveInside(root, 'notes/2026-12-03.md').startsWith(fs.realpathSync(root)) || resolveInside(root, 'notes/a.md').startsWith(root));
  for (const bad of ['../x', '/etc/passwd', 'notes/../../x']) assert.throws(() => resolveInside(root, bad), { code: 'PATH_OUTSIDE' });
  fs.symlinkSync('/tmp', path.join(root, 'link'));
  assert.throws(() => resolveInside(root, 'link/x.md'), { code: 'PATH_OUTSIDE' });
});
