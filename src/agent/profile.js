// The read-only agent profile. The argv is built in one place and checked before every spawn:
// any deviation (an extra flag, a wider tool list, another MCP server) throws UNSAFE_PROFILE.
// Flags verified against `claude --help` (CLI 2.1.326); test/profile.test.js pins them.
import path from 'node:path';

export const SERVER_READ = 'demo_read';
export const SERVER_ACTIONS = 'demo_actions';
export const READ_TOOLS = Object.freeze(['timetable_day', 'deadlines_upcoming', 'group_summary', 'messages_search']);
export const ACTION_TOOLS = Object.freeze(['propose_note', 'propose_deadline', 'propose_reply_draft']);
/** Built-in tools the model may use. File tools are confined to the read-only data dir by --restricted. */
export const BUILTIN_TOOLS = Object.freeze(['Read', 'Grep', 'Glob']);
export const ALLOWED_TOOLS = Object.freeze([
  ...BUILTIN_TOOLS,
  ...READ_TOOLS.map((t) => `mcp__${SERVER_READ}__${t}`),
  ...ACTION_TOOLS.map((t) => `mcp__${SERVER_ACTIONS}__${t}`),
]);
export const DISALLOWED_TOOLS = Object.freeze([
  'Bash',
  'Edit',
  'Write',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'Task',
  'Agent',
]);

const BOOLEAN_FLAGS = new Set([
  '-p',
  '--verbose',
  '--restricted',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--disable-slash-commands',
]);
const VALUE_FLAGS = new Set([
  '--output-format',
  '--model',
  '--setting-sources',
  '--permission-prompts',
  '--tools',
  '--allowedTools',
  '--disallowedTools',
  '--mcp-config',
  '--system-prompt',
  '--max-budget-usd',
]);
/** Every flag the profile is allowed to contain (used by the pin test). */
export const PROFILE_FLAGS = Object.freeze([...BOOLEAN_FLAGS, ...VALUE_FLAGS]);

export class UnsafeProfileError extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(`UNSAFE_PROFILE: ${reason}`);
    this.code = 'UNSAFE_PROFILE';
  }
}

/**
 * @param {{model: string, mcpConfigPath: string, systemPrompt: string, maxBudgetUsd?: number}} o
 * @returns {string[]}
 */
export function buildArgv({ model, mcpConfigPath, systemPrompt, maxBudgetUsd = 0 }) {
  const argv = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--model', model,
    '--setting-sources', '',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--restricted',
    '--permission-prompts', 'none',
    '--tools', BUILTIN_TOOLS.join(','),
    '--allowedTools', ALLOWED_TOOLS.join(','),
    '--disallowedTools', DISALLOWED_TOOLS.join(','),
    '--strict-mcp-config',
    '--mcp-config', mcpConfigPath,
    '--system-prompt', systemPrompt,
  ];
  if (maxBudgetUsd > 0) argv.push('--max-budget-usd', String(maxBudgetUsd));
  return argv;
}

const list = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);

/** Throws UnsafeProfileError unless `argv` is exactly the read-only profile. @param {string[]} argv */
export function assertReadOnlyProfile(argv) {
  /** @type {Map<string, string|true>} */
  const seen = new Map();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (seen.has(a)) throw new UnsafeProfileError(`duplicate ${a}`);
    if (BOOLEAN_FLAGS.has(a)) seen.set(a, true);
    else if (VALUE_FLAGS.has(a)) {
      if (i + 1 >= argv.length) throw new UnsafeProfileError(`${a} needs a value`);
      seen.set(a, argv[++i]);
    } else throw new UnsafeProfileError(`unexpected argument ${JSON.stringify(a)}`);
  }
  if (argv[0] !== '-p') throw new UnsafeProfileError('must start with -p');
  for (const f of ['--verbose', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) {
    if (!seen.has(f)) throw new UnsafeProfileError(`missing ${f}`);
  }
  if (seen.get('--output-format') !== 'stream-json') throw new UnsafeProfileError('output format must be stream-json');
  if (seen.get('--setting-sources') !== '') throw new UnsafeProfileError('setting sources must be empty');
  if (seen.get('--permission-prompts') !== 'none') throw new UnsafeProfileError('permission prompts must be none');
  if (!/^[a-z0-9.-]+$/.test(String(seen.get('--model') ?? ''))) throw new UnsafeProfileError('bad model id');
  if (typeof seen.get('--system-prompt') !== 'string') throw new UnsafeProfileError('missing system prompt');
  const tools = list(seen.get('--tools') ?? '');
  if (!tools.length || tools.some((t) => !BUILTIN_TOOLS.includes(t))) throw new UnsafeProfileError(`built-in tools widened: ${tools}`);
  const allowed = list(seen.get('--allowedTools') ?? '');
  const extra = allowed.filter((t) => !ALLOWED_TOOLS.includes(t));
  if (extra.length) throw new UnsafeProfileError(`allowedTools widened: ${extra.join(',')}`);
  const denied = new Set(list(seen.get('--disallowedTools') ?? ''));
  const missing = DISALLOWED_TOOLS.filter((t) => !denied.has(t));
  if (missing.length) throw new UnsafeProfileError(`disallowedTools narrowed: ${missing.join(',')}`);
  const mcp = String(seen.get('--mcp-config') ?? '');
  if (!path.isAbsolute(mcp) || !mcp.endsWith('.json')) throw new UnsafeProfileError('mcp config must be an absolute .json path');
  if (seen.has('--max-budget-usd') && !(Number(seen.get('--max-budget-usd')) > 0)) throw new UnsafeProfileError('bad budget');
  return true;
}

/**
 * The MCP config handed to the model: exactly two local stdio servers, nothing else.
 * The action server receives the socket path and a per-turn token; it holds no other credential.
 * @param {{nodeBin: string, rootDir: string, dataDir: string, sinksDir: string, socketPath: string, token: string, timeZone: string}} o
 */
export function buildMcpConfig({ nodeBin, rootDir, dataDir, sinksDir, socketPath, token, timeZone }) {
  const env = { TG_AGENT_ACTION_SOCKET: socketPath, TG_AGENT_ACTION_TOKEN: token };
  return {
    mcpServers: {
      [SERVER_READ]: {
        type: 'stdio',
        command: nodeBin,
        args: [path.join(rootDir, 'mcp', 'read-server.js'), '--data', dataDir, '--sinks', sinksDir, '--tz', timeZone],
        env,
      },
      [SERVER_ACTIONS]: {
        type: 'stdio',
        command: nodeBin,
        args: [path.join(rootDir, 'mcp', 'action-server.js')],
        env,
      },
    },
  };
}

/** @param {any} cfg @param {{nodeBin: string, rootDir: string}} expected */
export function assertMcpConfig(cfg, { nodeBin, rootDir }) {
  const names = Object.keys(cfg?.mcpServers ?? {}).sort();
  if (names.join(',') !== [SERVER_ACTIONS, SERVER_READ].sort().join(',')) throw new UnsafeProfileError(`mcp servers: ${names}`);
  for (const [name, file] of [[SERVER_READ, 'read-server.js'], [SERVER_ACTIONS, 'action-server.js']]) {
    const s = cfg.mcpServers[name];
    if (s.type !== 'stdio' || s.command !== nodeBin || s.args?.[0] !== path.join(rootDir, 'mcp', file)) {
      throw new UnsafeProfileError(`mcp server ${name} is not the bundled ${file}`);
    }
    const envKeys = Object.keys(s.env ?? {}).sort().join(',');
    if (envKeys !== 'TG_AGENT_ACTION_SOCKET,TG_AGENT_ACTION_TOKEN') throw new UnsafeProfileError(`mcp env for ${name}: ${envKeys}`);
  }
  return true;
}
