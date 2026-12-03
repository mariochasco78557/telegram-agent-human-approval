// End to end: fake Telegram + fake model CLI + REAL MCP servers + real socket, store, ledger, executors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runScenario, loadScenario, listScenarios } from '../mock/scenario-runner.js';

const started = Date.now();

for (const name of listScenarios()) {
  test(`scenario: ${name}`, async () => {
    const res = await runScenario(loadScenario(name), { timeoutMs: 10_000 });
    assert.deepEqual(res.failures, [], res.failures.join('\n'));
  });
}

test('the stranger scenario never started a model process', async () => {
  const res = await runScenario(loadScenario('stranger'));
  assert.equal(res.events.filter((e) => e.type === 'model_start').length, 0);
});

test('all scenarios together run in under 30 seconds', () => {
  assert.ok(Date.now() - started < 30_000, `took ${Date.now() - started} ms`);
});
