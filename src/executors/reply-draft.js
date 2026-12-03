// Save a reply draft to drafts/<key>.md. There is no send path: a human copies it out if they want.
import fs from 'node:fs';
import { ensurePrivateDir, resolveInside, writeFileAtomic } from '../fsutil.js';

/** @param {{sinksDir: string, payload: {to_code: string, body: string}, key: string}} o */
export function saveReplyDraft({ sinksDir, payload, key }) {
  const dir = ensurePrivateDir(resolveInside(sinksDir, 'drafts'));
  const name = `${key.slice(0, 16)}.md`;
  const file = resolveInside(dir, name);
  if (fs.existsSync(file)) return 'already applied';
  writeFileAtomic(file, `To: ${payload.to_code}\nStatus: draft, not sent\n\n${payload.body}\n`);
  return `draft saved as drafts/${name} (not sent)`;
}
