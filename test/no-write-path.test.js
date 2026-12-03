// Static checks: executors have no network or process path, drafts are never sent, the model-facing
// code holds no Telegram credential, and the package has no runtime dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from './helpers.js';

const read = (...p) => fs.readFileSync(path.join(ROOT_DIR, ...p), 'utf8');
const importsOf = (src) => [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
const NETWORK = ['node:net', 'node:http', 'node:https', 'node:http2', 'node:dgram', 'node:tls', 'node:child_process', 'node:worker_threads'];

test('executors import no network or process modules and never call fetch', () => {
  const dir = path.join(ROOT_DIR, 'src', 'executors');
  for (const f of fs.readdirSync(dir)) {
    const src = read('src', 'executors', f);
    for (const imp of importsOf(src)) {
      assert.ok(!NETWORK.includes(imp), `${f} imports ${imp}`);
      if (imp.startsWith('.')) assert.ok(['../fsutil.js', './note.js', './deadline.js', './reply-draft.js'].includes(imp), `${f} imports ${imp}`);
    }
    assert.doesNotMatch(src, /\bfetch\(|sendMessage|api\.call|process\.env/, f);
  }
});

test('MCP servers hold no Telegram credential and import nothing from the Telegram client', () => {
  for (const f of ['read-server.js', 'action-server.js', 'socket-client.js', 'jsonrpc-stdio.js']) {
    const src = read('mcp', f);
    assert.doesNotMatch(src, /telegram\/api|CREDENTIALS_DIRECTORY|TG_AGENT_TOKEN|api\.telegram\.org/, f);
    for (const imp of importsOf(src)) assert.ok(!['node:http', 'node:https'].includes(imp), `${f} imports ${imp}`);
  }
});

test('reply drafts have no send path anywhere in src/', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(path.join(ROOT_DIR, 'src'))) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /sendMail|smtp|nodemailer|gmail/i, path.basename(f));
  }
});

test('zero runtime dependencies', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.dependencies, undefined);
  const lock = JSON.parse(read('package-lock.json'));
  assert.deepEqual(Object.keys(lock.packages), ['']);
});
