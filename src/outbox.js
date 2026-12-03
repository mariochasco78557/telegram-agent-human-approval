// Bot-initiated messages (alerts, digests). Inside the window they are sent now; outside it they are
// queued as one file per message, so the bot and the alert unit can both enqueue without a shared lock.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensurePrivateDir, writeJsonAtomic } from './fsutil.js';

/**
 * @param {{dir: string, quiet: {isOpen: (now?: number) => boolean}, send: (text: string) => Promise<unknown>,
 *          clock?: () => number, log: any}} deps
 */
export function createOutbox({ dir, quiet, send, clock = Date.now, log }) {
  ensurePrivateDir(dir);
  const hashOf = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);

  /** @param {{text: string, key: string}} m @returns {boolean} false if a message with this key is already queued */
  function enqueue({ text, key }) {
    const h = hashOf(key);
    if (fs.readdirSync(dir).some((f) => f.endsWith(`-${h}.json`))) return false;
    writeJsonAtomic(path.join(dir, `${String(clock()).padStart(15, '0')}-${h}.json`), { text, key, queued_at: clock() });
    return true;
  }

  /** @param {{text: string, key: string}} m @returns {Promise<'sent'|'queued'|'duplicate'>} */
  async function notify(m) {
    if (quiet.isOpen(clock())) {
      await send(m.text);
      return 'sent';
    }
    return enqueue(m) ? 'queued' : 'duplicate';
  }

  /** Send everything queued, oldest first, if the window is open. Returns the number sent. */
  async function flush() {
    if (!quiet.isOpen(clock())) return 0;
    let n = 0;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      const file = path.join(dir, f);
      const m = JSON.parse(fs.readFileSync(file, 'utf8'));
      try {
        await send(`(queued) ${m.text}`);
      } catch (e) {
        log.warn('outbox_send_failed', { error: e });
        break; // keep order: retry this one on the next flush
      }
      fs.rmSync(file, { force: true });
      n++;
    }
    return n;
  }

  const size = () => fs.readdirSync(dir).filter((x) => x.endsWith('.json')).length;
  return { enqueue, notify, flush, size };
}
