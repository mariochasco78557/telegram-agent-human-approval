import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createPrivacyBridge } from '../src/privacy-bridge.js';
import { ROOT_DIR, tmpDir, writeScript } from './helpers.js';

const FAKE = [process.execPath, path.join(ROOT_DIR, 'mock', 'fake-pseudo.js')];

test('redact -> restore round trip with a fake `pseudo serve --stdio`', async (t) => {
  const b = createPrivacyBridge({ command: FAKE });
  t.after(() => b.close());
  const r = await b.redact('Robin Ashgrove missed the practical');
  assert.equal(r.text, '[STUDENT_A07] missed the practical');
  assert.match(r.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(await b.restore('Plan for [STUDENT_A07]: Tuesday', r.requestId), 'Plan for Robin Ashgrove: Tuesday');
});

test('restore is scoped to its request; unknown ids fail closed', async (t) => {
  const b = createPrivacyBridge({ command: FAKE });
  t.after(() => b.close());
  await assert.rejects(b.restore('[STUDENT_A07]', 'not-a-request'), { code: 'PRIVACY_BRIDGE' });
});

test('bridge that dies, hangs or is missing -> PRIVACY_BRIDGE error', async (t) => {
  const dir = tmpDir(t);
  const dies = createPrivacyBridge({ command: [process.execPath, writeScript(dir, 'die.js', 'process.exit(1)')] });
  await assert.rejects(dies.redact('x'), { code: 'PRIVACY_BRIDGE' });
  const hangs = createPrivacyBridge({ command: [process.execPath, writeScript(dir, 'hang.js', 'setInterval(()=>{},1000)')], timeoutMs: 200 });
  await assert.rejects(hangs.redact('x'), /timeout/);
  hangs.close();
  const missing = createPrivacyBridge({ command: ['/nonexistent/pseudo', 'serve', '--stdio'] });
  await assert.rejects(missing.redact('x'), { code: 'PRIVACY_BRIDGE' });
  const noId = createPrivacyBridge({ command: [process.execPath, writeScript(dir, 'noid.js', 'process.stdin.on("data",d=>{const r=JSON.parse(d);process.stdout.write(JSON.stringify({id:r.id,ok:true,text:"x"})+"\\n")})')] });
  await assert.rejects(noId.redact('x'), /request_id/);
  noId.close();
});
