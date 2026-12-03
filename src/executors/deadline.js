// Upsert a deadline in deadlines.json, keyed by the idempotency key.
import { resolveInside, readJson, writeJsonAtomic } from '../fsutil.js';

/** @param {{sinksDir: string, payload: {title: string, due: string, group_id: string|null}, key: string}} o */
export function upsertDeadline({ sinksDir, payload, key }) {
  const file = resolveInside(sinksDir, 'deadlines.json');
  const doc = readJson(file, { deadlines: {} });
  if (doc.deadlines[key]) return 'already applied';
  doc.deadlines[key] = { title: payload.title, due: payload.due, group_id: payload.group_id };
  writeJsonAtomic(file, doc);
  return `deadline saved (${Object.keys(doc.deadlines).length} in sink)`;
}
