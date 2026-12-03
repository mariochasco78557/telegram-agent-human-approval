#!/usr/bin/env node
// tg-agent run | demo [scenario] | check-profile | cards | alert <unit>
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import { loadConfig } from '../src/config.js';
import { createLogger, registerSecret } from '../src/log.js';
import { acquireLock, ensurePrivateDir, readJson } from '../src/fsutil.js';
import { createTelegramApi } from '../src/telegram/api.js';
import { createPoller } from '../src/telegram/poller.js';
import { createApp, ROOT_DIR } from '../src/app.js';
import { buildArgv, assertReadOnlyProfile } from '../src/agent/profile.js';
import { buildSystemPrompt } from '../src/agent/prompt.js';
import { createQuiet } from '../src/quiet.js';
import { createOutbox } from '../src/outbox.js';
import { runAlert } from '../src/alert.js';

const [, , cmd = 'help', ...rest] = process.argv;
const env = process.env;
const configPath = () => path.resolve(env.TG_AGENT_CONFIG ?? 'config.json');
const stateDir = () => path.resolve(env.TG_AGENT_STATE_DIR ?? 'state');

/** The token comes from systemd credentials. A plain env var is accepted only in mock mode. */
function readToken() {
  if (env.CREDENTIALS_DIRECTORY) {
    const file = path.join(env.CREDENTIALS_DIRECTORY, 'telegram-token');
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  }
  if (env.TG_AGENT_MOCK === '1' && env.TG_AGENT_TOKEN) return env.TG_AGENT_TOKEN.trim();
  throw new Error('NO_TOKEN: load it with systemd LoadCredentialEncrypted=telegram-token (see deploy/install.md); env tokens are accepted only with TG_AGENT_MOCK=1');
}

async function run() {
  const log = createLogger();
  const config = loadConfig(configPath());
  if (config.telegram.ipv4_first) dns.setDefaultResultOrder('ipv4first');
  const sd = ensurePrivateDir(stateDir());
  const release = acquireLock(path.join(sd, 'tg-agent.lock'));
  const token = readToken();
  registerSecret(token);
  const api = createTelegramApi({ token, baseUrl: config.telegram.api_base });
  const app = await createApp({ config, stateDir: sd, runtimeDir: env.TG_AGENT_RUNTIME_DIR, api, log });
  await app.start();
  app.startTimers();
  const poller = createPoller({ api, stateDir: sd, pollTimeoutS: config.telegram.poll_timeout_s, onUpdate: app.handleUpdate, log });
  const shutdown = async (signal) => {
    log.info('stopping', { signal });
    poller.stop();
    await app.stop();
    release();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  log.info('started', { owner_configured: true, model: config.model.name });
  try {
    await poller.run();
  } catch (e) {
    log.error('fatal', { error: e });
    release();
    process.exit(1);
  }
}

async function alert(unit) {
  const log = createLogger();
  const config = loadConfig(configPath());
  const sd = ensurePrivateDir(stateDir());
  const token = readToken();
  registerSecret(token);
  const api = createTelegramApi({ token, baseUrl: config.telegram.api_base });
  const quiet = createQuiet(config.quiet, { timeZone: config.timezone, stateDir: sd, clock: Date.now });
  const outbox = createOutbox({
    dir: path.join(sd, 'outbox'),
    quiet,
    send: (text) => api.call('sendMessage', { chat_id: config.owner.chat_id, text }),
    log,
  });
  const outcome = await runAlert({
    unit,
    result: env.MONITOR_SERVICE_RESULT,
    stateDir: sd,
    timeZone: config.timezone,
    minIntervalHours: config.alerts.min_interval_hours,
    outbox,
    log,
  });
  process.stdout.write(`${outcome}\n`);
}

function checkProfile() {
  const argv = buildArgv({
    model: 'claude-sonnet-5-5',
    mcpConfigPath: '/run/tg-agent/mcp-example.json',
    systemPrompt: buildSystemPrompt({ maxProposals: 3 }),
    maxBudgetUsd: 0.5,
  });
  assertReadOnlyProfile(argv);
  const shown = argv.map((a, i) => (argv[i - 1] === '--system-prompt' ? '<system prompt>' : a === '' ? '""' : a));
  process.stdout.write(`claude ${shown.join(' ')}\n\nOK: read-only profile verified.\n`);
}

function cards() {
  const doc = readJson(path.join(stateDir(), 'cards.json'), { cards: {} });
  const list = Object.values(doc.cards);
  if (!list.length) return process.stdout.write('No cards.\n');
  for (const c of list) process.stdout.write(`${c.id} ${c.state.padEnd(10)} ${c.type.padEnd(12)} ${c.tainted ? 'tainted' : ''}\n`);
}

async function demo(name = 'demo') {
  const { runScenario, loadScenario } = await import('../mock/scenario-runner.js');
  const { createPrinter } = await import('../mock/printer.js');
  const printer = createPrinter({ color: Boolean(process.stdout.isTTY || env.FORCE_COLOR) });
  printer.header(name === 'demo' ? 'telegram-agent-human-approval demo (mock Telegram, mock model, real MCP servers)' : `scenario: ${name}`);
  const res = await runScenario(loadScenario(name), { printer });
  printer.footer(res);
  process.exitCode = res.ok ? 0 : 1;
}

const usage = 'Usage: tg-agent run | demo [scenario] | check-profile | cards | alert <unit>\n';
try {
  if (cmd === 'run') await run();
  else if (cmd === 'demo') await demo(rest[0]);
  else if (cmd === 'check-profile') checkProfile();
  else if (cmd === 'cards') cards();
  else if (cmd === 'alert' && rest[0]) await alert(rest[0]);
  else process.stdout.write(usage);
} catch (e) {
  process.stderr.write(`tg-agent: ${/** @type {Error} */ (e).message}\n`);
  process.exitCode = 1;
}
void ROOT_DIR;
