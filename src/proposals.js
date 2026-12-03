// Code-owned guards for proposals. The model suggests; this file decides what a valid proposal is.
import crypto from 'node:crypto';
import { isValidDate, addDays, knownGroupIds, knownContacts } from './data.js';

export const TOOL_TO_TYPE = Object.freeze({
  propose_note: 'note',
  propose_deadline: 'deadline',
  propose_reply_draft: 'reply_draft',
});

/** The field the owner replaces when tapping Edit. */
export const EDITABLE_FIELD = Object.freeze({ note: 'text', deadline: 'title', reply_draft: 'body' });

export class ProposalError extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(reason);
    this.code = 'PROPOSAL_REJECTED';
  }
}

/** Strip control characters (keeps newlines and tabs) and trim. @param {unknown} s */
export function cleanText(s) {
  // eslint-disable-next-line no-control-regex
  return String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '').trim();
}

/** @param {unknown} s @param {string} field @param {number} max */
function text(s, field, max) {
  const v = cleanText(s);
  if (!v) throw new ProposalError(`${field} is empty`);
  if (v.length > max) throw new ProposalError(`${field} is longer than ${max} characters`);
  return v;
}

/**
 * Validate and normalise a proposal. Throws ProposalError with a reason the model gets back verbatim.
 * @param {string} type @param {any} args @param {{data: any, today: string}} ctx
 * @returns {Record<string, string|null>}
 */
export function validateProposal(type, args, { data, today }) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ProposalError('arguments must be an object');
  switch (type) {
    case 'note': {
      const date = String(args.date ?? today);
      if (!isValidDate(date)) throw new ProposalError('date must be YYYY-MM-DD');
      if (date < addDays(today, -30) || date > addDays(today, 30)) throw new ProposalError('note date must be within 30 days of today');
      return { text: text(args.text, 'text', 1000), date };
    }
    case 'deadline': {
      const due = String(args.due ?? '');
      if (!isValidDate(due)) throw new ProposalError('due must be YYYY-MM-DD');
      if (due < today) throw new ProposalError('due date is in the past');
      if (due > addDays(today, 365)) throw new ProposalError('due date is more than a year away');
      const group = args.group_id == null || args.group_id === '' ? null : String(args.group_id);
      if (group !== null && !knownGroupIds(data).includes(group)) throw new ProposalError(`unknown group ${group}`);
      return { title: text(args.title, 'title', 120), due, group_id: group };
    }
    case 'reply_draft': {
      const to = String(args.to_code ?? '');
      if (!knownContacts(data).includes(to)) throw new ProposalError(`unknown contact code ${to || '(empty)'}`);
      return { to_code: to, body: text(args.body, 'body', 2000) };
    }
    default:
      throw new ProposalError(`unknown proposal type ${type}`);
  }
}

/** JSON with sorted keys, so equal payloads always hash the same. @param {unknown} v @returns {string} */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(/** @type {any} */ (v)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Idempotency key: sha256(type + canonical payload). @param {string} type @param {unknown} payload */
export function idempotencyKey(type, payload) {
  return crypto.createHash('sha256').update(type + '\n' + canonicalJson(payload)).digest('hex');
}
