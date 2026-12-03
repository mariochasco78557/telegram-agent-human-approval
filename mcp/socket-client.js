// Client side of the action socket, used by both MCP servers. It carries the per-turn token it was
// given by the bot in its environment; it has no other credential.
import net from 'node:net';

/**
 * @param {{socketPath: string, token: string, request: Record<string, unknown>, timeoutMs?: number}} o
 * @returns {Promise<{ok: boolean, text: string}>}
 */
export function callSocket({ socketPath, token, request, timeoutMs = 110_000 }) {
  return new Promise((resolve) => {
    if (!socketPath || !token) return resolve({ ok: false, text: 'rejected: no action socket configured' });
    let buf = '';
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      conn.destroy();
      resolve(r);
    };
    const conn = net.createConnection(socketPath);
    conn.setEncoding('utf8');
    conn.setTimeout(timeoutMs, () => finish({ ok: false, text: 'rejected: bot did not answer in time' }));
    conn.on('connect', () => conn.write(JSON.stringify({ ...request, token }) + '\n'));
    conn.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      try {
        const r = JSON.parse(buf.slice(0, i));
        finish({ ok: Boolean(r.ok), text: String(r.text ?? '') });
      } catch {
        finish({ ok: false, text: 'rejected: bad answer from bot' });
      }
    });
    conn.on('error', (e) => finish({ ok: false, text: `rejected: socket error ${/** @type {any} */ (e).code ?? ''}`.trim() }));
    conn.on('close', () => finish({ ok: false, text: 'rejected: socket closed' }));
  });
}

export const socketFromEnv = (env = process.env) => ({
  socketPath: env.TG_AGENT_ACTION_SOCKET ?? '',
  token: env.TG_AGENT_ACTION_TOKEN ?? '',
});
