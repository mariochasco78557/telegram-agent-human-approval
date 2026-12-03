// Local HTTP server that implements the Bot API subset the bot uses, plus a scriptable "phone" that
// plays the owner (or a stranger). No network access; binds to 127.0.0.1 on a random port.
import http from 'node:http';
import { EventEmitter } from 'node:events';

/**
 * @param {{token: string, owner: {chat_id: number, user_id: number}, webhookUrl?: string, longPollCapMs?: number}} o
 */
export async function startFakeTelegram({ token, owner, webhookUrl = '', longPollCapMs = 200 }) {
  const events = new EventEmitter();
  /** @type {any[]} */
  const updates = [];
  /** @type {Map<number, any>} */
  const messages = new Map();
  /** @type {Array<{method: string, params: any}>} */
  const calls = [];
  let nextUpdateId = 1;
  let nextMessageId = 100;
  let nextCallbackId = 1;
  /** @type {Array<() => void>} */
  let pollWaiters = [];

  const pushUpdate = (u) => {
    updates.push({ update_id: nextUpdateId++, ...u });
    const w = pollWaiters;
    pollWaiters = [];
    for (const f of w) f();
  };

  const methods = {
    getMe: () => ({ id: 999000999, is_bot: true, first_name: 'Demo agent', username: 'demo_agent_bot' }),
    getWebhookInfo: () => ({ url: webhookUrl, pending_update_count: 0 }),
    getUpdates: async (p) => {
      const offset = Number(p.offset ?? 0);
      while (updates.length && updates[0].update_id < offset) updates.shift();
      if (!updates.length && Number(p.timeout) > 0) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, Math.min(Number(p.timeout) * 1000, longPollCapMs));
          pollWaiters.push(() => {
            clearTimeout(t);
            resolve(undefined);
          });
        });
      }
      return updates.filter((u) => u.update_id >= offset);
    },
    sendMessage: (p) => {
      const m = { message_id: nextMessageId++, chat: { id: p.chat_id, type: 'private' }, text: p.text, reply_markup: p.reply_markup, date: 0 };
      messages.set(m.message_id, m);
      events.emit('bot', { kind: 'send', message: m });
      return m;
    },
    editMessageText: (p) => {
      const m = messages.get(p.message_id);
      if (!m) throw Object.assign(new Error('Bad Request: message to edit not found'), { status: 400 });
      Object.assign(m, { text: p.text, reply_markup: p.reply_markup });
      events.emit('bot', { kind: 'edit', message: m });
      return m;
    },
    answerCallbackQuery: (p) => {
      events.emit('bot', { kind: 'answer', text: p.text ?? '', callback_query_id: p.callback_query_id });
      return true;
    },
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? '');
      const reply = (status, obj) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (!m || m[1] !== token) return reply(401, { ok: false, error_code: 401, description: 'Unauthorized' });
      const fn = methods[/** @type {keyof typeof methods} */ (m[2])];
      if (!fn) return reply(404, { ok: false, error_code: 404, description: 'Not Found: method not in fake' });
      let params = {};
      try {
        params = body ? JSON.parse(body) : {};
      } catch {
        return reply(400, { ok: false, error_code: 400, description: 'Bad Request: invalid JSON' });
      }
      calls.push({ method: m[2], params });
      try {
        reply(200, { ok: true, result: await fn(params) });
      } catch (e) {
        reply(400, { ok: false, error_code: 400, description: /** @type {Error} */ (e).message });
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;

  const phone = {
    /** @param {string} text @param {{forwarded?: boolean, fromId?: number, chatId?: number}} [o] */
    say(text, { forwarded = false, fromId = owner.user_id, chatId = owner.chat_id } = {}) {
      const message = {
        message_id: nextMessageId++,
        from: { id: fromId, is_bot: false, first_name: 'Owner' },
        chat: { id: chatId, type: 'private' },
        date: 0,
        text,
        ...(forwarded ? { forward_origin: { type: 'hidden_user', sender_user_name: 'someone', date: 0 } } : {}),
      };
      events.emit('owner', { kind: 'say', text, forwarded, fromId });
      pushUpdate({ message });
      return message;
    },
    /** @param {number} messageId @param {string} data @param {{fromId?: number}} [o] */
    tap(messageId, data, { fromId = owner.user_id } = {}) {
      const msg = messages.get(messageId);
      const id = String(nextCallbackId++);
      events.emit('owner', { kind: 'tap', data, messageId });
      pushUpdate({ callback_query: { id, from: { id: fromId, is_bot: false }, message: msg ?? { message_id: messageId, chat: { id: owner.chat_id, type: 'private' } }, data } });
      return id;
    },
    /** Wait for a bot event matching `pred`. Only events after the call are considered. */
    waitFor(pred, timeoutMs = 10_000) {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => {
          events.off('bot', on);
          reject(new Error('timeout waiting for bot event'));
        }, timeoutMs);
        const on = (e) => {
          if (pred(e)) {
            clearTimeout(t);
            events.off('bot', on);
            resolve(e);
          }
        };
        events.on('bot', on);
      });
    },
    messages: () => [...messages.values()],
  };

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    phone,
    events,
    calls,
    pendingUpdates: () => updates.length,
    close: () =>
      new Promise((r) => {
        for (const f of pollWaiters) f();
        server.closeAllConnections?.();
        server.close(() => r(undefined));
      }),
  };
}
