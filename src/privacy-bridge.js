// Optional bridge to a local pseudonymizer (for example `pseudo serve --stdio` from the sibling repo
// llm-pii-pseudonymizer). Protocol: one JSON object per line, matched by "id".
//   -> {"id":1,"op":"redact","text":"..."}                 <- {"id":1,"ok":true,"text":"...","request_id":"..."}
//   -> {"id":2,"op":"restore","text":"...","request_id":"..."} <- {"id":2,"ok":true,"text":"..."}
// Fail closed: if the bridge is configured but fails, the text is not sent to the model.
import { spawn } from 'node:child_process';

export class PrivacyBridgeError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(`PRIVACY_BRIDGE: ${message}`);
    this.code = 'PRIVACY_BRIDGE';
  }
}

/**
 * @param {{command: string[], timeoutMs?: number, spawnImpl?: typeof spawn, env?: NodeJS.ProcessEnv}} o
 */
export function createPrivacyBridge({ command, timeoutMs = 10_000, spawnImpl = spawn, env }) {
  /** @type {import('node:child_process').ChildProcessWithoutNullStreams|null} */
  let child = null;
  let nextId = 1;
  let buf = '';
  /** @type {Map<number, {resolve: Function, reject: Function, timer: NodeJS.Timeout}>} */
  const waiting = new Map();

  const failAll = (msg) => {
    for (const [id, w] of waiting) {
      clearTimeout(w.timer);
      w.reject(new PrivacyBridgeError(msg));
      waiting.delete(id);
    }
    child = null;
  };

  function ensure() {
    if (child) return child;
    const c = spawnImpl(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'ignore'], env: env ?? { PATH: process.env.PATH ?? '' } });
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const w = waiting.get(msg.id);
        if (!w) continue;
        waiting.delete(msg.id);
        clearTimeout(w.timer);
        if (msg.ok && typeof msg.text === 'string') w.resolve(msg);
        else w.reject(new PrivacyBridgeError(String(msg.error ?? 'bridge returned an error')));
      }
    });
    c.on('error', () => failAll('could not start'));
    c.on('exit', () => failAll('bridge exited'));
    c.stdin.on('error', () => {});
    child = /** @type {any} */ (c);
    return c;
  }

  /** @param {Record<string, unknown>} req @returns {Promise<any>} */
  function request(req) {
    const c = ensure();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new PrivacyBridgeError('timeout'));
      }, timeoutMs);
      waiting.set(id, { resolve, reject, timer });
      c.stdin.write(JSON.stringify({ id, ...req }) + '\n');
    });
  }

  return {
    /** @param {string} text @returns {Promise<{text: string, requestId: string}>} */
    async redact(text) {
      const r = await request({ op: 'redact', text });
      if (typeof r.request_id !== 'string') throw new PrivacyBridgeError('missing request_id');
      return { text: r.text, requestId: r.request_id };
    },
    /** @param {string} text @param {string} requestId @returns {Promise<string>} */
    async restore(text, requestId) {
      const r = await request({ op: 'restore', text, request_id: requestId });
      return r.text;
    },
    close() {
      child?.kill();
      child = null;
    },
  };
}
