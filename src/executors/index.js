// Executor registry. Executors write local files under one sinks directory and nothing else:
// no network, no child processes, no send path (test/no-write-path.test.js checks this statically).
import { ensurePrivateDir } from '../fsutil.js';
import { appendNote } from './note.js';
import { upsertDeadline } from './deadline.js';
import { saveReplyDraft } from './reply-draft.js';

const REGISTRY = Object.freeze({ note: appendNote, deadline: upsertDeadline, reply_draft: saveReplyDraft });

/** @param {{sinksDir: string}} o */
export function createExecutors({ sinksDir }) {
  ensurePrivateDir(sinksDir);
  return {
    types: Object.keys(REGISTRY),
    /**
     * Apply the effect of an approved card. Must be idempotent: running it twice with the same key
     * leaves the sink as if it ran once. Returns a short human-readable result.
     * @param {string} type @param {any} payload @param {string} key @returns {Promise<string>}
     */
    async run(type, payload, key) {
      const fn = REGISTRY[/** @type {keyof typeof REGISTRY} */ (type)];
      if (!fn) throw Object.assign(new Error(`no executor for ${type}`), { code: 'NO_EXECUTOR' });
      return fn({ sinksDir, payload, key });
    },
  };
}
