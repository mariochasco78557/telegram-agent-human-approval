// Unix socket between the credential-less MCP servers and the bot. One JSON line in, one JSON line out.
// The socket file is 0600 inside a 0700 directory; requests are handled one at a time.
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from './fsutil.js';

const MAX_LINE = 64 * 1024;

/**
 * @param {{socketPath: string, handler: (req: any) => Promise<{ok: boolean, text: string}>, log: any}} o
 * @returns {Promise<{close: () => Promise<void>, socketPath: string}>}
 */
export async function startActionSocket({ socketPath, handler, log }) {
  ensurePrivateDir(path.dirname(socketPath));
  fs.rmSync(socketPath, { force: true });
  let chain = Promise.resolve();

  const server = net.createServer((conn) => {
    let buf = '';
    let done = false;
    conn.setEncoding('utf8');
    conn.setTimeout(30_000, () => conn.destroy());
    const reply = (obj) => {
      done = true;
      conn.end(JSON.stringify(obj) + '\n');
    };
    conn.on('data', (d) => {
      if (done) return;
      buf += d;
      if (buf.length > MAX_LINE) return reply({ ok: false, text: 'rejected: request too large' });
      const i = buf.indexOf('\n');
      if (i < 0) return;
      const line = buf.slice(0, i);
      done = true;
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        return reply({ ok: false, text: 'rejected: bad json' });
      }
      chain = chain
        .then(() => handler(req))
        .then(
          (res) => reply(res),
          (e) => {
            log.error('socket_handler_failed', { error: e });
            reply({ ok: false, text: 'rejected: internal error' });
          },
        );
    });
    conn.on('error', () => {});
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve(undefined));
  });
  fs.chmodSync(socketPath, 0o600);
  return {
    socketPath,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        fs.rmSync(socketPath, { force: true });
      }),
  };
}
