// A turn is one owner message handled by one model process. Each turn has a random token that only
// that process receives; the action socket accepts requests only with the token of a turn in progress.
import crypto from 'node:crypto';

/**
 * @typedef {{id: string, token: string, chatId: number, tainted: boolean, reasons: string[],
 *            proposals: number, privacyRequestId: string|null, startedAt: number}} Turn
 */

/** @param {{maxProposals: number, clock?: () => number}} o */
export function createTurnRegistry({ maxProposals, clock = Date.now }) {
  /** @type {Map<string, Turn>} */
  const byToken = new Map();
  return {
    /** @param {{chatId: number, forwarded?: boolean}} o @returns {Turn} */
    begin({ chatId, forwarded = false }) {
      const turn = {
        id: crypto.randomBytes(4).toString('hex'),
        token: crypto.randomBytes(24).toString('hex'),
        chatId,
        tainted: forwarded,
        reasons: forwarded ? ['forwarded message'] : [],
        proposals: 0,
        privacyRequestId: null,
        startedAt: clock(),
      };
      byToken.set(turn.token, turn);
      return turn;
    },
    /** Constant-time lookup by token. @param {unknown} token */
    get(token) {
      if (typeof token !== 'string' || token.length !== 48) return null;
      const probe = Buffer.from(token);
      for (const [k, t] of byToken) {
        if (crypto.timingSafeEqual(Buffer.from(k), probe)) return t;
      }
      return null;
    },
    /** @param {Turn} turn @param {string} reason */
    taint(turn, reason) {
      turn.tainted = true;
      if (!turn.reasons.includes(reason)) turn.reasons.push(reason);
    },
    /** @param {Turn} turn */
    canPropose(turn) {
      return turn.proposals < maxProposals;
    },
    /** @param {Turn} turn */
    end(turn) {
      byToken.delete(turn.token);
    },
    get size() {
      return byToken.size;
    },
  };
}
