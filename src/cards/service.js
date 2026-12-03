// Card workflow: create from a proposal, then approve / edit / reject / retry from button taps.
// Exactly-once effect = CAS claim (pending -> executing) + ledger start/commit + idempotent executors.
import { renderCard, parseCallbackData } from './render.js';
import { EDITABLE_FIELD, validateProposal, idempotencyKey, ProposalError } from '../proposals.js';

export class SimulatedCrash extends Error {
  constructor() {
    super('simulated crash between sink write and ledger commit');
    this.code = 'SIMULATED_CRASH';
  }
}

/**
 * @param {{store: ReturnType<typeof import('./store.js').createCardStore>,
 *          ledger: ReturnType<typeof import('./ledger.js').openLedger>,
 *          executors: ReturnType<typeof import('../executors/index.js').createExecutors>,
 *          tg: {send: Function, edit: Function, answer: Function},
 *          autonomy: Record<string, string>, timeZone: string, log: any,
 *          proposalContext: () => {data: any, today: string},
 *          faults?: {crashAfterSink?: boolean}}} deps
 */
export function createCardService({ store, ledger, executors, tg, autonomy, timeZone, log, proposalContext, faults = {} }) {
  /** chat id -> card id waiting for edited text */
  const pendingEdits = new Map();

  /** @param {import('./store.js').Card} card */
  async function refresh(card) {
    const view = renderCard(card, { timeZone });
    if (card.message_id) {
      await tg.edit(card.chat_id, card.message_id, view.text, view.reply_markup).catch((e) => log.warn('card_edit_failed', { id: card.id, error: e }));
    } else {
      const msg = await tg.send(card.chat_id, view.text, view.reply_markup);
      store.setMessage(card.id, msg.message_id);
    }
  }

  /**
   * Execute a card already claimed (state "executing"). Safe to call again after a crash.
   * @param {import('./store.js').Card} card @returns {Promise<string>}
   */
  async function executeClaimed(card) {
    if (ledger.isCommitted(card.key)) {
      store.transition(card.id, ['executing'], 'done', { result: 'Already applied earlier (same idempotency key).' });
      return 'done';
    }
    ledger.append({ key: card.key, card_id: card.id, phase: 'start' });
    let result;
    try {
      result = await executors.run(card.type, card.payload, card.key);
    } catch (e) {
      const code = /** @type {any} */ (e).code ?? 'EXECUTOR_FAILED';
      log.error('executor_failed', { id: card.id, type: card.type, error: e });
      store.transition(card.id, ['executing'], 'error', { error: String(code) });
      return 'error';
    }
    if (faults.crashAfterSink) {
      faults.crashAfterSink = false;
      throw new SimulatedCrash(); // the process "dies" here: sink written, ledger not committed
    }
    ledger.append({ key: card.key, card_id: card.id, phase: 'commit', result });
    store.transition(card.id, ['executing'], 'done', { result: `(${result})` });
    return 'done';
  }

  /** @param {string} id @returns {Promise<string>} outcome */
  async function approve(id) {
    const claim = store.transition(id, ['pending', 'error'], 'executing', { error: undefined });
    if (!claim.ok) return claim.reason ?? 'unknown';
    const outcome = await executeClaimed(/** @type {any} */ (claim.card));
    return outcome === 'done' ? 'approved' : 'error';
  }

  /**
   * Create a card from a validated proposal and show it to the owner.
   * @param {{type: string, payload: any, tainted: boolean, reasons: string[], chatId: number, editedFrom?: string}} p
   */
  async function propose({ type, payload, tainted, reasons, chatId, editedFrom }) {
    const key = idempotencyKey(type, payload);
    const card = store.create({ type, payload, key, tainted, reasons: [...reasons], chat_id: chatId, auto: false, edited_from: editedFrom });
    if (autonomy[type] === 'auto' && !tainted) {
      store.transition(card.id, ['pending'], 'executing', { auto: true });
      await executeClaimed(card);
      await refresh(card);
      return { card, text: `card ${card.id} executed automatically: ${card.state}` };
    }
    await refresh(card);
    return { card, text: `card ${card.id} pending approval` };
  }

  const ANSWERS = {
    approved: 'Approved and executed once.',
    error: 'Execution failed. Nothing was committed.',
    executing: 'Already in progress.',
    done: 'Already done. Nothing repeated.',
    expired: 'This card has expired. Nothing was changed.',
    rejected: 'This card was rejected.',
    superseded: 'This card was replaced by an edited one.',
    not_found: 'Unknown card.',
  };

  /** @param {any} cq callback_query */
  async function handleCallback(cq) {
    const parsed = parseCallbackData(cq.data);
    if (!parsed) return tg.answer(cq.id, 'Unknown button.');
    const card = store.get(parsed.id);
    if (!card) return tg.answer(cq.id, ANSWERS.not_found);
    const before = `${card.state}|${card.updated_at}`;
    let answer;
    if (parsed.action === 'approve' || parsed.action === 'retry') {
      const outcome = await approve(parsed.id);
      answer = ANSWERS[/** @type {keyof typeof ANSWERS} */ (outcome)] ?? outcome;
    } else if (parsed.action === 'reject') {
      const t = store.transition(parsed.id, ['pending', 'error'], 'rejected');
      answer = t.ok ? 'Rejected. Nothing was changed.' : ANSWERS[/** @type {keyof typeof ANSWERS} */ (t.reason)] ?? String(t.reason);
    } else {
      const fresh = store.transition(parsed.id, ['pending'], 'pending'); // also applies the TTL check
      if (fresh.ok) {
        pendingEdits.set(card.chat_id, card.id);
        await tg.send(card.chat_id, `Send the new ${EDITABLE_FIELD[card.type]} for card ${card.id}, or /cancel.`, { force_reply: true });
        answer = 'Waiting for your edited text.';
      } else answer = ANSWERS[/** @type {keyof typeof ANSWERS} */ (fresh.reason)] ?? String(fresh.reason);
    }
    await tg.answer(cq.id, answer);
    const latest = store.get(parsed.id);
    // Re-render only if something changed: Telegram rejects edits that leave the message identical.
    if (latest && `${latest.state}|${latest.updated_at}` !== before) await refresh(latest);
    return answer;
  }

  /** @param {number} chatId */
  const hasPendingEdit = (chatId) => pendingEdits.has(chatId);

  /** The owner's next message after tapping Edit replaces the editable field. @param {number} chatId @param {string} text */
  async function applyEdit(chatId, text) {
    const id = pendingEdits.get(chatId);
    pendingEdits.delete(chatId);
    if (text.trim() === '/cancel') return tg.send(chatId, 'Edit cancelled. The card is unchanged.');
    const old = store.get(id);
    if (!old || old.state !== 'pending') return tg.send(chatId, `Card ${id} is no longer pending; nothing was changed.`);
    let payload;
    try {
      payload = validateProposal(old.type, { ...old.payload, [EDITABLE_FIELD[old.type]]: text }, proposalContext());
    } catch (e) {
      if (!(e instanceof ProposalError)) throw e;
      pendingEdits.set(chatId, id);
      return tg.send(chatId, `Not valid: ${e.message}. Send it again, or /cancel.`);
    }
    const created = await propose({ type: old.type, payload, tainted: old.tainted, reasons: old.reasons, chatId, editedFrom: old.id });
    const t = store.transition(old.id, ['pending'], 'superseded', { superseded_by: created.card.id });
    if (t.card) await refresh(t.card);
    return created;
  }

  /** Expire overdue cards and update their messages. */
  async function expireDue() {
    for (const c of store.expireDue()) await refresh(c);
  }

  /** After a restart: interrupted cards go back to pending and are shown again. */
  async function recover() {
    for (const c of store.recover()) await refresh(c);
  }

  return { propose, approve, handleCallback, applyEdit, hasPendingEdit, expireDue, recover, refresh };
}
