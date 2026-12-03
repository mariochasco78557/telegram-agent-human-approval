// Append-only execution ledger (JSON lines, O_APPEND + fsync). A key with a "commit" line has had its
// effect applied; a key with only "start" was interrupted and is safe to replay (sinks are idempotent).
import fs from 'node:fs';
import { appendLineDurable } from '../fsutil.js';

/** @param {string} file @param {{clock?: () => number}} [o] */
export function openLedger(file, { clock = Date.now } = {}) {
  /** @type {Map<string, {started: number, committed: number}>} */
  const byKey = new Map();
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue; // a torn last line after power loss: ignore it, the phase is simply not recorded
      }
      const s = byKey.get(e.key) ?? { started: 0, committed: 0 };
      if (e.phase === 'start') s.started++;
      if (e.phase === 'commit') s.committed++;
      byKey.set(e.key, s);
    }
  }
  return {
    /** @param {{key: string, card_id: string, phase: 'start'|'commit', result?: string}} e */
    append(e) {
      appendLineDurable(file, JSON.stringify({ ...e, ts: new Date(clock()).toISOString() }));
      const s = byKey.get(e.key) ?? { started: 0, committed: 0 };
      if (e.phase === 'start') s.started++;
      if (e.phase === 'commit') s.committed++;
      byKey.set(e.key, s);
    },
    /** @param {string} key */
    isCommitted: (key) => (byKey.get(key)?.committed ?? 0) > 0,
    /** @param {string} key */
    stats: (key) => byKey.get(key) ?? { started: 0, committed: 0 },
  };
}
