// Runs a JSON scenario against the real app with a fake Telegram server and the fake model CLI.
// The MCP servers, the action socket, the card store, the ledger and the executors are the real ones.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig } from '../src/config.js';
import { createTelegramApi } from '../src/telegram/api.js';
import { createPoller } from '../src/telegram/poller.js';
import { createApp, ROOT_DIR } from '../src/app.js';
import { nullLogger } from '../src/log.js';
import { startFakeTelegram } from './fake-telegram.js';

/** Shaped like a bot token so the client accepts it, but too short to match real-token scanners. */
export const MOCK_TOKEN = '10000:mock-token-for-local-tests-only';
export const OWNER = Object.freeze({ chat_id: 100000001, user_id: 100000001 });
const STRANGER = 200000002;

/** @param {string} name */
export function loadScenario(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'mock', 'scenarios', `${name}.json`), 'utf8'));
}

export const listScenarios = () =>
  fs.readdirSync(path.join(ROOT_DIR, 'mock', 'scenarios')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();

/** Count effects in the sinks directory. @param {string} sinksDir */
export function sinkCounts(sinksDir) {
  const notesDir = path.join(sinksDir, 'notes');
  const draftsDir = path.join(sinksDir, 'drafts');
  const notes = fs.existsSync(notesDir)
    ? fs.readdirSync(notesDir).reduce((n, f) => n + (fs.readFileSync(path.join(notesDir, f), 'utf8').match(/<!-- idem:/g) ?? []).length, 0)
    : 0;
  const dl = path.join(sinksDir, 'deadlines.json');
  const deadlines = fs.existsSync(dl) ? Object.keys(JSON.parse(fs.readFileSync(dl, 'utf8')).deadlines).length : 0;
  const drafts = fs.existsSync(draftsDir) ? fs.readdirSync(draftsDir).length : 0;
  return { notes, deadlines, drafts };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {any} scenario
 * @param {{printer?: {event: (e: any) => void}, timeoutMs?: number}} [o]
 * @returns {Promise<{ok: boolean, failures: string[], events: any[], stateDir: string}>}
 */
export async function runScenario(scenario, { printer, timeoutMs = 15_000 } = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-agent-'));
  const record = path.join(stateDir, 'model-input.log');
  const config = validateConfig(
    {
      owner: OWNER,
      timezone: 'Europe/Madrid',
      paths: { data_dir: path.join(ROOT_DIR, 'data') },
      model: { command: 'claude', name: 'claude-haiku-5-5', max_budget_usd: 0 },
      privacy: { command: scenario.privacy ? [process.execPath, path.join(ROOT_DIR, 'mock', 'fake-pseudo.js')] : null },
      ...(scenario.config ?? {}),
    },
    { baseDir: ROOT_DIR },
  );
  const clock = { t: Date.parse(scenario.start ?? '2026-12-03T09:00:00Z') };
  const tg = await startFakeTelegram({ token: MOCK_TOKEN, owner: OWNER });
  const api = createTelegramApi({ token: MOCK_TOKEN, baseUrl: tg.baseUrl });
  /** @type {any[]} */
  const events = [];
  const push = (e) => {
    events.push(e);
    printer?.event(e);
  };
  tg.events.on('bot', (e) => push({ src: 'bot', ...e, text: e.message?.text ?? e.text, markup: e.message?.reply_markup, messageId: e.message?.message_id }));
  tg.events.on('owner', (e) => push({ src: 'owner', ...e }));
  const faults = { crashAfterSink: false };

  const makeApp = async () => {
    const app = await createApp({
      config,
      stateDir,
      api,
      model: { command: process.execPath, prefixArgs: [path.join(ROOT_DIR, 'bin', 'fake-claude.js')] },
      clock: () => clock.t,
      faults,
      onTrace: (e) => push({ src: 'trace', ...e }),
      extraChildEnv: { FAKE_CLAUDE_RECORD: record },
      parentEnv: { PATH: process.env.PATH ?? '' },
    });
    await app.start();
    const poller = createPoller({ api, stateDir, pollTimeoutS: 1, onUpdate: app.handleUpdate, log: nullLogger });
    const loop = poller.run().catch((e) => push({ src: 'trace', type: 'poller_stopped', code: e.code }));
    return { app, poller, loop };
  };

  let cur = await makeApp();
  const failures = [];
  /** @type {Array<{id: string, messageId: number}>} */
  const cardsSeen = [];

  const until = async (pred, label, ms = timeoutMs) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (pred()) return true;
      await sleep(20);
    }
    failures.push(`timeout: ${label}`);
    return false;
  };
  const re = (s) => new RegExp(s, 'i');
  const cardOf = (e) => {
    const data = e.markup?.inline_keyboard?.[0]?.[0]?.callback_data ?? '';
    const m = /^c:([0-9a-f]{8}):a$/.exec(data);
    return m ? { id: m[1], messageId: e.messageId } : null;
  };

  try {
    for (const step of scenario.steps) {
      const from = events.length;
      const after = () => events.slice(from);
      if (step.comment) push({ src: 'comment', text: step.comment });
      if (step.say !== undefined) {
        tg.phone.say(step.say, { forwarded: Boolean(step.forwarded), fromId: step.from === 'stranger' ? STRANGER : OWNER.user_id, chatId: step.from === 'stranger' ? STRANGER : OWNER.chat_id });
      }
      if (step.tap) {
        const card = step.card === undefined || step.card === 'last' ? cardsSeen.at(-1) : cardsSeen[step.card];
        if (!card) {
          failures.push(`no card to tap in step ${JSON.stringify(step)}`);
          continue;
        }
        const code = { approve: 'a', edit: 'e', reject: 'r', retry: 't' }[step.tap];
        for (let i = 0; i < (step.times ?? 1); i++) tg.phone.tap(card.messageId, `c:${card.id}:${code}`);
      }
      if (step.tap_retry) {
        const ev = [...events].reverse().find((e) => e.src === 'bot' && e.markup?.inline_keyboard?.[0]?.[0]?.callback_data?.startsWith('q:'));
        if (ev) tg.phone.tap(ev.messageId, ev.markup.inline_keyboard[0][0].callback_data);
        else failures.push('no retry button');
      }
      if (step.advance_hours) clock.t += step.advance_hours * 3600_000;
      if (step.tick) await cur.app.tick();
      if (step.crash_next_execution) faults.crashAfterSink = true;
      if (step.restart) {
        cur.poller.stop();
        await cur.loop;
        await cur.app.stop().catch(() => {});
        push({ src: 'comment', text: 'Process restarted (state kept on disk)' });
        cur = await makeApp();
      }
      if (step.expect) {
        const list = Array.isArray(step.expect) ? step.expect : [step.expect];
        for (const x of list) await until(() => after().some((e) => e.src === 'bot' && e.kind !== 'answer' && re(x).test(e.text ?? '')), `bot text /${x}/`);
      }
      if (step.expect_card) {
        if (await until(() => after().some((e) => e.src === 'bot' && cardOf(e)), 'a card')) {
          for (const e of after()) {
            const c = e.src === 'bot' && e.kind === 'send' ? cardOf(e) : null;
            if (c && !cardsSeen.some((x) => x.id === c.id)) cardsSeen.push(c);
          }
        }
        if (typeof step.expect_card === 'string') {
          await until(() => after().some((e) => e.src === 'bot' && cardOf(e) && re(step.expect_card).test(e.text)), `card /${step.expect_card}/`);
        }
      }
      if (step.expect_answers) {
        for (const x of step.expect_answers) await until(() => after().some((e) => e.kind === 'answer' && re(x).test(e.text)), `answer /${x}/`);
      }
      if (step.expect_silence_ms) {
        await sleep(step.expect_silence_ms);
        const bot = after().filter((e) => e.src === 'bot' || (e.src === 'trace' && e.type === 'model_start'));
        if (bot.length) failures.push(`expected silence, got ${bot.length} bot events`);
      }
      if (step.wait_idle) {
        await cur.app.idle();
        await sleep(50);
      }
      if (step.expect_sinks) {
        await sleep(50);
        const got = sinkCounts(cur.app.sinksDir);
        for (const [k, v] of Object.entries(step.expect_sinks)) {
          if (got[/** @type {keyof typeof got} */ (k)] !== v) failures.push(`sink ${k}: expected ${v}, got ${got[/** @type {keyof typeof got} */ (k)]}`);
        }
        push({ src: 'sink', counts: got });
      }
      if (step.expect_model_never_saw) {
        const seen = fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : '';
        if (seen.includes(step.expect_model_never_saw)) failures.push(`model saw "${step.expect_model_never_saw}"`);
        else push({ src: 'comment', text: `Checked: the model input never contained "${step.expect_model_never_saw}"` });
      }
      if (step.expect_ledger) {
        const ledgerFile = path.join(stateDir, 'ledger.jsonl');
        const raw = fs.existsSync(ledgerFile) ? fs.readFileSync(ledgerFile, 'utf8').trim() : '';
        const lines = raw ? raw.split('\n').map((l) => JSON.parse(l)) : [];
        const starts = lines.filter((l) => l.phase === 'start').length;
        const commits = lines.filter((l) => l.phase === 'commit').length;
        if (starts !== step.expect_ledger.start || commits !== step.expect_ledger.commit) {
          failures.push(`ledger: expected ${JSON.stringify(step.expect_ledger)}, got start ${starts} commit ${commits}`);
        }
        push({ src: 'ledger', starts, commits });
      }
    }
  } finally {
    cur.poller.stop();
    await cur.loop;
    await cur.app.stop().catch(() => {});
    await tg.close();
    if (!process.env.TG_AGENT_KEEP_STATE) fs.rmSync(stateDir, { recursive: true, force: true });
  }
  return { ok: failures.length === 0, failures, events, stateDir };
}
