import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunner, childEnv } from '../src/agent/runner.js';
import { buildArgv } from '../src/agent/profile.js';
import { tmpDir, writeScript } from './helpers.js';

const argv = buildArgv({ model: 'claude-haiku-5-5', mcpConfigPath: '/tmp/m.json', systemPrompt: 's' });
const ev = (o) => `console.log(${JSON.stringify(JSON.stringify(o))});`;
const OK = ev({ type: 'result', subtype: 'success', is_error: false, result: 'hello' });
const TOOL = ev({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__demo_read__timetable_day', input: {} }] } });

function runnerFor(t, code, opts = {}) {
  const dir = tmpDir(t);
  const script = writeScript(dir, 'child.js', code);
  return createRunner({ command: process.execPath, prefixArgs: [script], concurrency: 2, queue: 1, timeoutMs: 3000, maxTurns: 3, killGraceMs: 200, ...opts });
}
const go = (r, extra = {}) => r.run({ argv, stdin: 'hi', env: { PATH: process.env.PATH ?? '' }, cwd: process.cwd(), ...extra });

test('returns the result text and reports tool calls', async (t) => {
  const seen = [];
  const r = runnerFor(t, TOOL + OK);
  const res = await go(r, { onEvent: (e) => seen.push(e.name) });
  assert.equal(res.text, 'hello');
  assert.deepEqual(seen, ['mcp__demo_read__timetable_day']);
});

test('timeout kills the process and says TIMEOUT', async (t) => {
  const r = runnerFor(t, 'setInterval(() => {}, 1000);', { timeoutMs: 300 });
  await assert.rejects(go(r), { code: 'TIMEOUT' });
});

test('more tool calls than max_turns -> TOO_MANY_TURNS', async (t) => {
  const r = runnerFor(t, TOOL.repeat(5) + 'setInterval(() => {}, 1000);');
  await assert.rejects(go(r), { code: 'TOO_MANY_TURNS' });
});

test('a crash carries the real cause (exit code and stderr tail)', async (t) => {
  const r = runnerFor(t, 'console.error("upstream overloaded 529"); process.exit(3);');
  await assert.rejects(go(r), (e) => e.code === 'EXIT_3' && /overloaded 529/.test(e.message));
});

test('an error result is reported as MODEL_ERROR', async (t) => {
  const r = runnerFor(t, ev({ type: 'result', subtype: 'error_max_budget_usd', is_error: true }));
  await assert.rejects(go(r), (e) => e.code === 'MODEL_ERROR' && /budget/.test(e.message));
});

test('missing binary -> SPAWN_FAILED', async () => {
  const r = createRunner({ command: '/nonexistent/claude', concurrency: 1, queue: 0, timeoutMs: 1000, maxTurns: 3 });
  await assert.rejects(go(r), { code: 'SPAWN_FAILED' });
});

test('concurrency cap and queue: third waits, fourth is refused with QUEUE_FULL', async (t) => {
  const r = runnerFor(t, `setTimeout(() => { ${OK} }, 300);`);
  const a = go(r);
  const b = go(r);
  await new Promise((res) => setImmediate(res));
  assert.equal(r.active, 2);
  const c = go(r);
  await new Promise((res) => setImmediate(res));
  assert.equal(r.waiting, 1);
  await assert.rejects(go(r), { code: 'QUEUE_FULL' });
  assert.deepEqual((await Promise.all([a, b, c])).map((x) => x.text), ['hello', 'hello', 'hello']);
  assert.equal(r.active, 0);
});

test('an unsafe argv is refused before spawning', async (t) => {
  const r = runnerFor(t, OK);
  await assert.rejects(r.run({ argv: [...argv, '--dangerously-skip-permissions'], stdin: '', env: {}, cwd: '.' }), { code: 'UNSAFE_PROFILE' });
});

test('child env is an allowlist: the Telegram token never reaches the model process', () => {
  const env = childEnv({ PATH: '/bin', HOME: '/h', TG_AGENT_TOKEN: 'secret', CREDENTIALS_DIRECTORY: '/run/c', AWS_SECRET_ACCESS_KEY: 'x' }, 'Europe/Madrid');
  assert.deepEqual(Object.keys(env).sort(), ['CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'HOME', 'PATH', 'TZ']);
});
