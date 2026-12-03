// Owner allowlist. Both the chat id and the user id must match, and the chat must be private.
// Anything else is dropped before it can reach the model or a card; it is only counted.

/** @param {any} update */
export function senderOf(update) {
  if (update?.callback_query) {
    const cq = update.callback_query;
    return { kind: 'callback', userId: cq.from?.id, chatId: cq.message?.chat?.id, chatType: cq.message?.chat?.type };
  }
  const msg = update?.message;
  if (msg) return { kind: 'message', userId: msg.from?.id, chatId: msg.chat?.id, chatType: msg.chat?.type };
  return { kind: 'other', userId: undefined, chatId: undefined, chatType: undefined };
}

/**
 * @param {{owner: {chat_id: number, user_id: number}, log: any}} deps
 */
export function createAuth({ owner, log }) {
  let ignored = 0;
  return {
    /** @param {any} update @returns {{ok: boolean, kind: string}} */
    check(update) {
      const s = senderOf(update);
      const ok =
        s.kind !== 'other' && s.chatType === 'private' && s.chatId === owner.chat_id && s.userId === owner.user_id;
      if (!ok) {
        ignored++;
        log.count('unknown_sender');
        log.warn('update_ignored', { kind: s.kind, ignored_total: ignored });
      }
      return { ok, kind: s.kind };
    },
    get ignored() {
      return ignored;
    },
  };
}
