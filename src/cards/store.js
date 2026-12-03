// Card state machine persisted to one JSON file. Transitions are synchronous (check, mutate, fsync)
// so within the single bot process each one is an atomic compare-and-set.
import crypto from 'node:crypto';
import { readJson, writeJsonAtomic } from '../fsutil.js';

export const STATES = Object.freeze(['pending', 'executing', 'done', 'error', 'rejected', 'expired', 'superseded']);
export const TERMINAL = Object.freeze(['done', 'rejected', 'expired', 'superseded']);

/**
 * @typedef {{id: string, type: string, payload: Record<string, any>, key: string, state: string,
 *   created_at: number, expires_at: number, updated_at: number, tainted: boolean, reasons: string[],
 *   chat_id: number, message_id: number|null, auto: boolean, result?: string, error?: string,
 *   superseded_by?: string, edited_from?: string, recovered?: boolean}} Card
 */

/**
 * @param {{file: string, ttlMs: number, clock?: () => number, newId?: () => string}} o
 */
export function createCardStore({ file, ttlMs, clock = Date.now, newId = () => crypto.randomBytes(4).toString('hex') }) {
  /** @type {Record<string, Card>} */
  const cards = readJson(file, { cards: {} }).cards;
  const persist = () => writeJsonAtomic(file, { cards });

  /** @param {Card} c */
  const isExpired = (c) => c.state === 'pending' && clock() >= c.expires_at;

  function expire(c) {
    c.state = 'expired';
    c.updated_at = clock();
  }

  return {
    /** @param {Omit<Card, 'id'|'state'|'created_at'|'expires_at'|'updated_at'|'message_id'>} input */
    create(input) {
      let id = newId();
      while (cards[id]) id = newId();
      const now = clock();
      /** @type {Card} */
      const card = { ...input, id, state: 'pending', created_at: now, updated_at: now, expires_at: now + ttlMs, message_id: null };
      cards[id] = card;
      persist();
      return card;
    },
    /** @param {string} id */
    get: (id) => cards[id] ?? null,
    /** @param {(c: Card) => boolean} [pred] */
    list: (pred = () => true) => Object.values(cards).filter(pred).sort((a, b) => a.created_at - b.created_at),

    /**
     * Compare-and-set. Pending cards past their TTL become "expired" first and the transition fails.
     * @param {string} id @param {string[]} from @param {string} to @param {Partial<Card>} [patch]
     * @returns {{ok: boolean, card: Card|null, reason?: string}}
     */
    transition(id, from, to, patch = {}) {
      const c = cards[id];
      if (!c) return { ok: false, card: null, reason: 'not_found' };
      if (isExpired(c)) {
        expire(c);
        persist();
        return { ok: false, card: c, reason: 'expired' };
      }
      if (!from.includes(c.state)) return { ok: false, card: c, reason: c.state };
      Object.assign(c, patch, { state: to, updated_at: clock() });
      persist();
      return { ok: true, card: c };
    },

    /** @param {string} id @param {number} messageId */
    setMessage(id, messageId) {
      if (cards[id]) {
        cards[id].message_id = messageId;
        persist();
      }
    },

    /** Mark overdue pending cards as expired; returns them so their messages can be edited. */
    expireDue() {
      const out = Object.values(cards).filter(isExpired);
      for (const c of out) expire(c);
      if (out.length) persist();
      return out;
    },

    /** On start: a card left in "executing" was interrupted by a crash. Back to pending for a new tap. */
    recover() {
      const out = Object.values(cards).filter((c) => c.state === 'executing');
      for (const c of out) Object.assign(c, { state: 'pending', recovered: true, updated_at: clock(), expires_at: clock() + ttlMs });
      if (out.length) persist();
      return out;
    },

    /** Drop terminal cards older than `ms`. */
    purge(ms) {
      const cutoff = clock() - ms;
      let n = 0;
      for (const [id, c] of Object.entries(cards)) {
        if (TERMINAL.includes(c.state) && c.updated_at < cutoff) {
          delete cards[id];
          n++;
        }
      }
      if (n) persist();
      return n;
    },
  };
}
