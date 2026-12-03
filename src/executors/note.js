// Append a note to notes/<date>.md. The marker <!-- idem:KEY --> makes a replay a no-op.
import fs from 'node:fs';
import { ensurePrivateDir, resolveInside, appendLineDurable } from '../fsutil.js';

/** @param {{sinksDir: string, payload: {text: string, date: string}, key: string}} o */
export function appendNote({ sinksDir, payload, key }) {
  const dir = ensurePrivateDir(resolveInside(sinksDir, 'notes'));
  const file = resolveInside(dir, `${payload.date}.md`);
  const marker = `<!-- idem:${key} -->`;
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(marker)) return 'already applied';
  const body = payload.text.replace(/\r?\n/g, ' ');
  appendLineDurable(file, `- ${body} ${marker}`);
  return `note added to notes/${payload.date}.md`;
}
