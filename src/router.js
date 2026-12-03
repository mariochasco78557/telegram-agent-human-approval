// Update dispatch. Order matters: the allowlist runs first, so unknown senders never reach a command,
// a card or the model.

/** @param {any} msg */
export function isForwarded(msg) {
  return Boolean(msg.forward_origin || msg.forward_from || msg.forward_from_chat || msg.forward_sender_name || msg.is_automatic_forward);
}

/**
 * @param {{auth: {check: (u: any) => {ok: boolean}},
 *          cards: {handleCallback: Function, hasPendingEdit: Function, applyEdit: Function},
 *          commands: Record<string, (chatId: number, arg: string) => Promise<unknown>>,
 *          agent: {dispatch: (m: {chatId: number, text: string, forwarded: boolean}) => void, retry: (id: string, cq: any) => Promise<unknown>},
 *          send: (chatId: number, text: string) => Promise<unknown>}} deps
 */
export function createRouter({ auth, cards, commands, agent, send }) {
  /** @param {any} update @returns {Promise<string>} what happened, for logs and tests */
  return async function handleUpdate(update) {
    if (!auth.check(update).ok) return 'ignored';
    if (update.callback_query) {
      const cq = update.callback_query;
      if (/^q:[0-9a-f]{8}$/.test(String(cq.data))) {
        await agent.retry(String(cq.data).slice(2), cq);
        return 'retry';
      }
      await cards.handleCallback(cq);
      return 'callback';
    }
    const msg = update.message;
    const chatId = msg.chat.id;
    if (typeof msg.text !== 'string') {
      await send(chatId, 'Only text messages are supported.');
      return 'unsupported';
    }
    if (cards.hasPendingEdit(chatId)) {
      await cards.applyEdit(chatId, msg.text);
      return 'edit';
    }
    const cmd = /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(msg.text.trim());
    if (cmd) {
      const fn = commands[cmd[1].toLowerCase()] ?? commands.help;
      await fn(chatId, (cmd[2] ?? '').trim());
      return 'command';
    }
    agent.dispatch({ chatId, text: msg.text, forwarded: isForwarded(msg) });
    return 'agent';
  };
}
