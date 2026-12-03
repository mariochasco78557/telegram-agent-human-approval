// Minimal MCP server over stdio: line-delimited JSON-RPC 2.0 with initialize, tools/list, tools/call, ping.
// Arguments are validated against each tool's inputSchema (types, required, no extra properties).

export const PROTOCOL_VERSION = '2025-06-18';

/**
 * @typedef {{name: string, description: string, inputSchema: any, annotations?: any,
 *            handler: (args: any) => Promise<{text: string, isError?: boolean}>}} Tool
 */

/** @param {any} schema @param {any} args @returns {string|null} error message */
export function checkArgs(schema, args) {
  if (args === undefined) args = {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  const props = schema.properties ?? {};
  for (const k of Object.keys(args)) if (!(k in props)) return `unknown argument ${k}`;
  for (const k of schema.required ?? []) if (args[k] === undefined || args[k] === null) return `missing argument ${k}`;
  for (const [k, v] of Object.entries(args)) {
    const want = props[k].type;
    const types = Array.isArray(want) ? want : [want];
    const got = v === null ? 'null' : Number.isInteger(v) ? 'integer' : typeof v;
    const ok = types.some((t) => t === got || (t === 'number' && got === 'integer'));
    if (!ok) return `argument ${k} must be ${types.join(' or ')}`;
    if (typeof v === 'string' && props[k].maxLength && v.length > props[k].maxLength) return `argument ${k} is too long`;
    if (typeof v === 'number' && props[k].maximum !== undefined && v > props[k].maximum) return `argument ${k} is too large`;
    if (typeof v === 'number' && props[k].minimum !== undefined && v < props[k].minimum) return `argument ${k} is too small`;
  }
  return null;
}

/**
 * Pure request handler (exported for tests). Returns the response object, or null for notifications.
 * @param {{name: string, version: string, tools: Tool[]}} server @param {any} msg
 */
export async function handleMessage(server, msg) {
  const isRequest = msg && typeof msg === 'object' && msg.jsonrpc === '2.0' && 'id' in msg;
  if (!isRequest) {
    if (msg && msg.jsonrpc === '2.0' && typeof msg.method === 'string') return null; // notification
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  switch (msg.method) {
    case 'initialize':
      return ok({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: server.name, version: server.version },
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({
        tools: server.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })),
      });
    case 'tools/call': {
      const tool = server.tools.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${String(msg.params?.name)}`);
      const bad = checkArgs(tool.inputSchema, msg.params?.arguments);
      if (bad) return fail(-32602, bad);
      try {
        const r = await tool.handler(msg.params?.arguments ?? {});
        return ok({ content: [{ type: 'text', text: r.text }], isError: Boolean(r.isError) });
      } catch (e) {
        return ok({ content: [{ type: 'text', text: `error: ${/** @type {Error} */ (e).message}` }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${String(msg.method)}`);
  }
}

/** Serve on stdin/stdout. Requests are answered in order. @param {{name: string, version: string, tools: Tool[]}} server */
export function serveStdio(server, { input = process.stdin, output = process.stdout } = {}) {
  let buf = '';
  let chain = Promise.resolve();
  input.setEncoding('utf8');
  input.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      chain = chain.then(async () => {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
          return;
        }
        const res = await handleMessage(server, msg);
        if (res) output.write(JSON.stringify(res) + '\n');
      });
    }
  });
}
