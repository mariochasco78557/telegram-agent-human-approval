// Card text and inline keyboard. Plain text (no parse_mode), so model-written text cannot inject markup.
import { zonedParts } from '../quiet.js';

export const ACTIONS = Object.freeze({ a: 'approve', e: 'edit', r: 'reject', t: 'retry' });
const TITLES = { note: 'Add a note', deadline: 'Add a deadline', reply_draft: 'Save a reply draft (never sent)' };
const STATE_LINE = {
  pending: 'Waiting for your decision.',
  executing: 'Executing...',
  done: 'Done.',
  error: 'Failed. Nothing was committed; you can retry.',
  rejected: 'Rejected. Nothing was changed.',
  expired: 'Expired. Nothing was changed.',
  superseded: 'Replaced by an edited card.',
};

/** @param {string} id @param {keyof typeof ACTIONS} action */
export function callbackData(id, action) {
  const data = `c:${id}:${action}`;
  if (Buffer.byteLength(data, 'utf8') > 64) throw new Error('callback_data longer than 64 bytes');
  return data;
}

/** @param {string} data @returns {{id: string, action: string}|null} */
export function parseCallbackData(data) {
  const m = /^c:([0-9a-f]{8}):([aert])$/.exec(String(data));
  return m ? { id: m[1], action: ACTIONS[/** @type {keyof typeof ACTIONS} */ (m[2])] } : null;
}

/** @param {any} payload @param {string} type */
function payloadLines(type, payload) {
  switch (type) {
    case 'note':
      return [`Date: ${payload.date}`, `Text: ${payload.text}`];
    case 'deadline':
      return [`Title: ${payload.title}`, `Due: ${payload.due}`, `Group: ${payload.group_id ?? '(all)'}`];
    case 'reply_draft':
      return [`To: ${payload.to_code}`, 'Body:', payload.body];
    default:
      return [JSON.stringify(payload)];
  }
}

/**
 * @param {import('./store.js').Card} card @param {{timeZone: string}} o
 * @returns {{text: string, reply_markup: {inline_keyboard: any[][]}}}
 */
export function renderCard(card, { timeZone }) {
  const exp = zonedParts(card.expires_at, timeZone);
  const lines = [`Proposal ${card.id}: ${TITLES[card.type] ?? card.type}`, ...payloadLines(card.type, card.payload), ''];
  if (card.tainted) {
    lines.push(`WARNING: built from third-party text (${card.reasons.join(', ')}). Manual approval only.`);
  }
  if (card.recovered && card.state === 'pending') lines.push('This card was interrupted by a restart. Approving again is safe.');
  if (card.edited_from) lines.push(`Edited version of ${card.edited_from}.`);
  lines.push(`Key ${card.key.slice(0, 12)} · expires ${exp.date} ${exp.hm}`);
  let status = STATE_LINE[card.state] ?? card.state;
  if (card.state === 'done' && card.auto) status = 'Done automatically (clean turn, autonomy enabled for this type).';
  if (card.state === 'done' && card.result) status += ` ${card.result}`;
  if (card.state === 'error' && card.error) status += ` (${card.error})`;
  if (card.state === 'superseded' && card.superseded_by) status = `Replaced by card ${card.superseded_by}.`;
  lines.push(status);

  /** @type {any[][]} */
  const keyboard = [];
  if (card.state === 'pending') {
    keyboard.push([
      { text: 'Approve', callback_data: callbackData(card.id, 'a') },
      { text: 'Edit', callback_data: callbackData(card.id, 'e') },
      { text: 'Reject', callback_data: callbackData(card.id, 'r') },
    ]);
  } else if (card.state === 'error') {
    keyboard.push([
      { text: 'Retry', callback_data: callbackData(card.id, 't') },
      { text: 'Reject', callback_data: callbackData(card.id, 'r') },
    ]);
  }
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard } };
}
