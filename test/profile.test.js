import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildArgv, assertReadOnlyProfile, buildMcpConfig, assertMcpConfig, ALLOWED_TOOLS, PROFILE_FLAGS, DISALLOWED_TOOLS,
} from '../src/agent/profile.js';
import { ROOT_DIR } from './helpers.js';

const base = () => buildArgv({ model: 'claude-sonnet-5-5', mcpConfigPath: '/run/x/mcp.json', systemPrompt: 'sys', maxBudgetUsd: 0.5 });
const withValue = (argv, flag, value) => {
  const a = [...argv];
  a[a.indexOf(flag) + 1] = value;
  return a;
};

test('the built profile passes its own check', () => {
  assert.equal(assertReadOnlyProfile(base()), true);
});

test('every flag in the profile exists in the pinned `claude --help` capture', () => {
  const pinned = new Set(fs.readFileSync(path.join(ROOT_DIR, 'test', 'fixtures', 'claude-cli-flags.txt'), 'utf8').split('\n').filter((l) => l.startsWith('--')));
  for (const f of PROFILE_FLAGS) {
    if (f === '-p') continue;
    assert.ok(pinned.has(f), `flag ${f} is not in the pinned CLI help`);
  }
});

const widenings = {
  'Bash added to --tools': (a) => withValue(a, '--tools', 'Read,Grep,Glob,Bash'),
  'Write added to --allowedTools': (a) => withValue(a, '--allowedTools', [...ALLOWED_TOOLS, 'Write'].join(',')),
  'wildcard MCP server allowed': (a) => withValue(a, '--allowedTools', [...ALLOWED_TOOLS, 'mcp__other__*'].join(',')),
  'Bash removed from --disallowedTools': (a) => withValue(a, '--disallowedTools', DISALLOWED_TOOLS.filter((t) => t !== 'Bash').join(',')),
  'skip permissions flag': (a) => [...a, '--dangerously-skip-permissions'],
  'permission mode override': (a) => [...a, '--permission-mode', 'bypassPermissions'],
  'extra directory': (a) => [...a, '--add-dir', '/'],
  'settings file': (a) => [...a, '--settings', '{}'],
  'non-strict MCP config': (a) => a.filter((x) => x !== '--strict-mcp-config'),
  'restricted mode removed': (a) => a.filter((x) => x !== '--restricted'),
  'session persistence on': (a) => a.filter((x) => x !== '--no-session-persistence'),
  'user settings loaded': (a) => withValue(a, '--setting-sources', 'user'),
  'interactive permission prompts': (a) => withValue(a, '--permission-prompts', 'host'),
  'relative MCP config': (a) => withValue(a, '--mcp-config', 'mcp.json'),
  'duplicate tools flag': (a) => [...a, '--tools', 'Read'],
  'not print mode': (a) => a.slice(1),
  'text output': (a) => withValue(a, '--output-format', 'text'),
};
for (const [name, mutate] of Object.entries(widenings)) {
  test(`profile widening is detected: ${name}`, () => {
    assert.throws(() => assertReadOnlyProfile(mutate(base())), { code: 'UNSAFE_PROFILE' });
  });
}

test('MCP config has exactly the two bundled servers and only the socket env', () => {
  const o = { nodeBin: '/usr/bin/node', rootDir: ROOT_DIR, dataDir: '/d', sinksDir: '/s', socketPath: '/r/a.sock', token: 'x'.repeat(48), timeZone: 'UTC' };
  const cfg = buildMcpConfig(o);
  assert.equal(assertMcpConfig(cfg, o), true);
  const extra = structuredClone(cfg);
  extra.mcpServers.web = { type: 'stdio', command: 'npx', args: ['some-server'] };
  assert.throws(() => assertMcpConfig(extra, o), { code: 'UNSAFE_PROFILE' });
  const leaky = structuredClone(cfg);
  leaky.mcpServers.demo_actions.env.TELEGRAM_TOKEN = 'nope';
  assert.throws(() => assertMcpConfig(leaky, o), { code: 'UNSAFE_PROFILE' });
  const swapped = structuredClone(cfg);
  swapped.mcpServers.demo_read.args[0] = '/tmp/evil.js';
  assert.throws(() => assertMcpConfig(swapped, o), { code: 'UNSAFE_PROFILE' });
});
