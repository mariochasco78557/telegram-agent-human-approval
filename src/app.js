// Composition root: wires config, state, the model runner, the action socket and the card workflow.
// Used by `tg-agent run`, by the demo and by the end-to-end tests (with fakes for Telegram and the model).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ensurePrivateDir, readJson, writeJsonAtomic, pickRuntimeDir } from './fsutil.js';
import { nullLogger } from './log.js';
import { createAuth } from './auth.js';
import { chunkText } from './telegram/api.js';
import { createRouter } from './router.js';
import { buildArgv, buildMcpConfig, assertMcpConfig } from './agent/profile.js';
import { buildSystemPrompt, buildUserPrompt } from './agent/prompt.js';
import { createRunner, childEnv } from './agent/runner.js';
import { fallbackReply } from './agent/fallback.js';
import { createTurnRegistry } from './turn.js';
import { startActionSocket } from './action-socket.js';
import { createCardStore } from './cards/store.js';
import { openLedger } from './cards/ledger.js';
import { createCardService } from './cards/service.js';
import { createExecutors } from './executors/index.js';
import { TOOL_TO_TYPE, validateProposal, ProposalError } from './proposals.js';
import { createQuiet, zonedParts } from './quiet.js';
import { createOutbox } from './outbox.js';
import { createPrivacyBridge } from './privacy-bridge.js';
import { loadData } from './data.js';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HELP = [
  'I answer questions about your timetable, deadlines and groups, and I turn changes into proposal cards.',
  'Nothing is written until you tap Approve. Drafts are saved, never sent.',
  '',
  '/status  limits, queue and quiet hours',
  '/cards   pending proposals',
  '/quiet   [off | 3h | until monday] mute bot-initiated messages',
  '/help    this text',
].join('\n');

/**
 * @param {{config: any, stateDir: string, runtimeDir?: string, api: {call: Function},
 *          model?: {command: string, prefixArgs?: string[]}, clock?: () => number, log?: any,
 *          faults?: {crashAfterSink?: boolean}, onTrace?: (e: any) => void,
 *          extraChildEnv?: Record<string, string>, nodeBin?: string, parentEnv?: NodeJS.ProcessEnv}} o
 */
export async function createApp({
  config,
  stateDir,
  runtimeDir,
  api,
  model = { command: config.model.command, prefixArgs: [] },
  clock = Date.now,
  log = nullLogger,
  faults = {},
  onTrace = () => {},
  extraChildEnv = {},
  nodeBin = process.execPath,
  parentEnv = process.env,
}) {
  ensurePrivateDir(stateDir);
  const tz = config.timezone;
  const L = config.limits;
  const sinksDir = path.join(stateDir, 'sinks');
  const data = loadData(config.paths.data_dir);
  const today = () => zonedParts(clock(), tz).date;
  const ownerChat = config.owner.chat_id;

  const tg = {
    send: (chatId, text, reply_markup) =>
      api.call('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}) }),
    edit: (chatId, messageId, text, reply_markup) =>
      api.call('editMessageText', { chat_id: chatId, message_id: messageId, text, ...(reply_markup ? { reply_markup } : {}) }),
    answer: (id, text) => api.call('answerCallbackQuery', { callback_query_id: id, text }),
  };

  const store = createCardStore({ file: path.join(stateDir, 'cards.json'), ttlMs: config.cards.ttl_hours * 3600_000, clock });
  const ledger = openLedger(path.join(stateDir, 'ledger.jsonl'), { clock });
  const executors = createExecutors({ sinksDir });
  const extraDeadlines = () => Object.values(readJson(path.join(sinksDir, 'deadlines.json'), { deadlines: {} }).deadlines);
  const cards = createCardService({
    store, ledger, executors, tg, log, faults,
    autonomy: config.autonomy,
    timeZone: tz,
    proposalContext: () => ({ data, today: today() }),
  });
  const quiet = createQuiet(config.quiet, { timeZone: tz, stateDir, clock });
  const outbox = createOutbox({ dir: path.join(stateDir, 'outbox'), quiet, send: (t) => tg.send(ownerChat, t), clock, log });
  const turns = createTurnRegistry({ maxProposals: L.max_proposals_per_turn, clock });
  const runner = createRunner({
    command: model.command,
    prefixArgs: model.prefixArgs ?? [],
    concurrency: L.concurrency,
    queue: L.queue,
    timeoutMs: L.timeout_s * 1000,
    maxTurns: L.max_turns,
  });
  const privacy = config.privacy.command ? createPrivacyBridge({ command: config.privacy.command }) : null;
  const auth = createAuth({ owner: config.owner, log });
  const rtDir = pickRuntimeDir(runtimeDir ?? path.join(stateDir, 'run'));
  const socketPath = path.join(rtDir, 'action.sock');
  const usageFile = path.join(stateDir, 'usage.json');
  /** @type {Map<string, {chatId: number, text: string, forwarded: boolean}>} */
  const retries = new Map();
  /** @type {Set<Promise<unknown>>} */
  const tasks = new Set();
  /** @type {{close: () => Promise<void>}|null} */
  let socket = null;
  /** @type {NodeJS.Timeout[]} */
  const timers = [];

  /** @param {Record<string, unknown>} args @param {string} requestId */
  async function restoreArgs(args, requestId) {
    const out = {};
    for (const [k, v] of Object.entries(args)) out[k] = typeof v === 'string' && privacy ? await privacy.restore(v, requestId) : v;
    return out;
  }

  /** Requests from the MCP servers. Only the token of a turn in progress is accepted. */
  async function onSocketRequest(req) {
    const turn = turns.get(req?.token);
    if (!turn) {
      log.count('socket_rejected');
      return { ok: false, text: 'rejected: no turn in progress' };
    }
    if (req.op === 'taint') {
      const reason = String(req.reason ?? 'untrusted read').slice(0, 60);
      turns.taint(turn, reason);
      onTrace({ type: 'taint', turn: turn.id, reason });
      return { ok: true, text: 'tainted' };
    }
    if (req.op !== 'propose') return { ok: false, text: 'rejected: unknown op' };
    const type = TOOL_TO_TYPE[/** @type {keyof typeof TOOL_TO_TYPE} */ (req.tool)];
    if (!type) return { ok: false, text: 'rejected: unknown tool' };
    if (!turns.canPropose(turn)) return { ok: false, text: `rejected: at most ${L.max_proposals_per_turn} proposals per message` };
    let payload;
    try {
      const args = turn.privacyRequestId ? await restoreArgs(req.args ?? {}, turn.privacyRequestId) : req.args;
      payload = validateProposal(type, args, { data, today: today() });
    } catch (e) {
      if (e instanceof ProposalError || /** @type {any} */ (e).code === 'PRIVACY_BRIDGE') return { ok: false, text: `rejected: ${/** @type {Error} */ (e).message}` };
      throw e;
    }
    turn.proposals++;
    const { text } = await cards.propose({ type, payload, tainted: turn.tainted, reasons: turn.reasons, chatId: turn.chatId });
    onTrace({ type: 'card', turn: turn.id, tainted: turn.tainted });
    return { ok: true, text };
  }

  function takeDailySlot() {
    const u = readJson(usageFile, { date: '', calls: 0 });
    if (u.date !== today()) Object.assign(u, { date: today(), calls: 0 });
    if (u.calls >= L.daily_model_calls) return false;
    u.calls++;
    writeJsonAtomic(usageFile, u);
    return true;
  }

  /** @param {number} chatId @param {string} code @param {string} text @param {boolean} forwarded */
  async function replyFallback(chatId, code, text, forwarded) {
    const fb = fallbackReply({ code, text, data, today: today(), extraDeadlines: extraDeadlines() });
    let markup;
    if (fb.retry) {
      const id = crypto.randomBytes(4).toString('hex');
      retries.set(id, { chatId, text, forwarded });
      while (retries.size > 20) retries.delete(/** @type {string} */ (retries.keys().next().value));
      markup = { inline_keyboard: [[{ text: 'Retry', callback_data: `q:${id}` }]] };
    }
    onTrace({ type: 'fallback', code: String(code).split(':')[0] });
    await tg.send(chatId, fb.text, markup);
  }

  /** One owner message -> one model process. @param {{chatId: number, text: string, forwarded: boolean}} m */
  async function ask({ chatId, text, forwarded }) {
    if (text.length > L.max_message_chars) return tg.send(chatId, `Message too long (${text.length} > ${L.max_message_chars} characters).`);
    if (!takeDailySlot()) return replyFallback(chatId, 'DAILY_CAP', text, forwarded);
    const turn = turns.begin({ chatId, forwarded });
    const mcpFile = path.join(rtDir, `mcp-${turn.id}.json`);
    try {
      let modelText = text;
      if (privacy) {
        try {
          const r = await privacy.redact(text);
          modelText = r.text;
          turn.privacyRequestId = r.requestId;
        } catch {
          return await replyFallback(chatId, 'PRIVACY_BRIDGE', text, forwarded);
        }
      }
      const mcp = buildMcpConfig({ nodeBin, rootDir: ROOT_DIR, dataDir: config.paths.data_dir, sinksDir, socketPath, token: turn.token, timeZone: tz });
      assertMcpConfig(mcp, { nodeBin, rootDir: ROOT_DIR });
      writeJsonAtomic(mcpFile, mcp);
      const argv = buildArgv({
        model: config.model.name,
        mcpConfigPath: mcpFile,
        systemPrompt: buildSystemPrompt({ maxProposals: L.max_proposals_per_turn }),
        maxBudgetUsd: config.model.max_budget_usd,
      });
      onTrace({ type: 'model_start', turn: turn.id, tainted: turn.tainted });
      const res = await runner.run({
        argv,
        stdin: buildUserPrompt({ text: modelText, forwarded, now: clock(), timeZone: tz }),
        env: childEnv(parentEnv, tz, extraChildEnv),
        cwd: config.paths.data_dir,
        onEvent: (e) => onTrace({ ...e, turn: turn.id }),
      });
      let answer = res.text || '(empty answer)';
      if (turn.privacyRequestId && privacy) answer = await privacy.restore(answer, turn.privacyRequestId);
      if (turn.tainted) answer += `\n\n(Third-party text was involved: ${turn.reasons.join(', ')}. Any card from this message needs your tap.)`;
      for (const chunk of chunkText(answer)) await tg.send(chatId, chunk);
    } catch (e) {
      const code = String(/** @type {any} */ (e).code ?? 'UNEXPECTED');
      log.warn('model_failed', { code, error: e });
      if (code === 'UNSAFE_PROFILE') return tg.send(chatId, 'Refused to start the model: the agent profile failed its safety check. Nothing was changed.');
      await replyFallback(chatId, code, text, forwarded);
    } finally {
      turns.end(turn);
      fs.rmSync(mcpFile, { force: true });
    }
  }

  const agent = {
    /** Model work runs in the background so button taps are never stuck behind a slow model. */
    dispatch(m) {
      const p = ask(m)
        .catch((e) => log.error('ask_failed', { error: e }))
        .finally(() => tasks.delete(p));
      tasks.add(p);
    },
    /** @param {string} id @param {any} cq */
    async retry(id, cq) {
      const r = retries.get(id);
      retries.delete(id);
      await tg.answer(cq.id, r ? 'Retrying.' : 'Nothing to retry.');
      if (r) agent.dispatch(r);
    },
  };

  const commands = {
    start: (chatId) => tg.send(chatId, HELP),
    help: (chatId) => tg.send(chatId, HELP),
    cancel: (chatId) => tg.send(chatId, 'Nothing to cancel.'),
    quiet: (chatId, arg) => tg.send(chatId, quiet.command(arg)),
    status: (chatId) => {
      const u = readJson(usageFile, { date: '', calls: 0 });
      const pending = store.list((c) => c.state === 'pending').length;
      return tg.send(chatId, [
        `Model calls today: ${u.date === today() ? u.calls : 0}/${L.daily_model_calls}`,
        `Model processes: ${runner.active} running, ${runner.waiting} waiting (max ${L.concurrency} + ${L.queue})`,
        `Pending cards: ${pending}`,
        `Queued bot messages: ${outbox.size()}`,
        `Ignored updates from unknown senders: ${auth.ignored}`,
        quiet.status(),
      ].join('\n'));
    },
    cards: (chatId) => {
      const pending = store.list((c) => c.state === 'pending');
      if (!pending.length) return tg.send(chatId, 'No pending cards.');
      return tg.send(chatId, pending.map((c) => `${c.id} ${c.type}${c.tainted ? ' (third-party text)' : ''}`).join('\n'));
    },
  };

  const handleUpdate = createRouter({ auth, cards, commands, agent, send: (c, t) => tg.send(c, t) });

  return {
    handleUpdate,
    cards,
    store,
    ledger,
    quiet,
    outbox,
    socketPath,
    sinksDir,
    async start() {
      socket = await startActionSocket({ socketPath, handler: onSocketRequest, log });
      await cards.recover();
    },
    /** Periodic work: expire cards, flush the outbox, purge old cards. */
    async tick() {
      await cards.expireDue();
      await outbox.flush();
      store.purge(config.cards.purge_days * 86400_000);
    },
    startTimers(everyMs = 60_000) {
      const t = setInterval(() => this.tick().catch((e) => log.error('tick_failed', { error: e })), everyMs);
      t.unref();
      timers.push(t);
    },
    /** Wait for background model work to finish. */
    async idle() {
      while (tasks.size) await Promise.allSettled([...tasks]);
    },
    async stop() {
      for (const t of timers) clearInterval(t);
      await this.idle();
      await socket?.close();
      privacy?.close();
    },
  };
}
