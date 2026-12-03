// MCP protocol conformance for both servers, in-process and over real stdio.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { handleMessage, checkArgs, PROTOCOL_VERSION } from '../mcp/jsonrpc-stdio.js';
import { createReadServer, CLEAN_READS } from '../mcp/read-server.js';
import { createActionServer } from '../mcp/action-server.js';
import { ROOT_DIR } from './helpers.js';

const DATA = path.join(ROOT_DIR, 'data');
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const call = (name, args) => rpc(9, 'tools/call', { name, arguments: args });

test('initialize, tools/list, ping, notifications and unknown methods', async () => {
  const s = createReadServer({ dataDir: DATA, today: () => '2026-12-03', taint: async () => ({ ok: true, text: '' }) });
  const init = await handleMessage(s, rpc(1, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {} }));
  assert.equal(init.result.protocolVersion, PROTOCOL_VERSION);
  assert.equal(init.result.serverInfo.name, 'demo_read');
  const list = await handleMessage(s, rpc(2, 'tools/list'));
  assert.deepEqual(list.result.tools.map((t) => t.name), ['timetable_day', 'deadlines_upcoming', 'group_summary', 'messages_search']);
  assert.ok(list.result.tools.every((t) => t.annotations.readOnlyHint === true));
  assert.deepEqual((await handleMessage(s, rpc(3, 'ping'))).result, {});
  assert.equal(await handleMessage(s, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal((await handleMessage(s, rpc(4, 'resources/list'))).error.code, -32601);
  assert.equal((await handleMessage(s, { id: 5 })).error.code, -32600);
});

test('unknown tool and bad params are JSON-RPC errors', async () => {
  const s = createReadServer({ dataDir: DATA });
  assert.equal((await handleMessage(s, call('delete_everything', {}))).error.code, -32602);
  assert.match((await handleMessage(s, call('timetable_day', {}))).error.message, /missing argument date/);
  assert.match((await handleMessage(s, call('timetable_day', { date: 5 }))).error.message, /must be string/);
  assert.match((await handleMessage(s, call('timetable_day', { date: '2026-12-03', x: 1 }))).error.message, /unknown argument/);
  assert.match((await handleMessage(s, call('deadlines_upcoming', { days: 900 }))).error.message, /too large/);
  assert.equal(checkArgs({ properties: { a: { type: ['string', 'null'] } } }, { a: null }), null);
  assert.match(String(checkArgs({ properties: {} }, [])), /object/);
});

test('clean reads return the fictional data', async () => {
  const s = createReadServer({ dataDir: DATA, today: () => '2026-12-03' });
  const day = JSON.parse((await handleMessage(s, call('timetable_day', { date: '2026-12-04' }))).result.content[0].text);
  assert.equal(day.weekday, 5);
  assert.equal(day.entries[0].group, 'ROBOTICS-2');
  const dl = JSON.parse((await handleMessage(s, call('deadlines_upcoming', { days: 7 }))).result.content[0].text);
  assert.deepEqual(dl.map((d) => d.due), ['2026-12-09']);
  const g = (await handleMessage(s, call('group_summary', { group_id: 'NOPE' }))).result;
  assert.equal(g.isError, true);
  assert.equal((await handleMessage(s, call('timetable_day', { date: '2026-13-40' }))).result.isError, true);
  assert.deepEqual(CLEAN_READS, ['timetable_day', 'deadlines_upcoming', 'group_summary']);
});

test('action server forwards proposals and returns the bot answer verbatim', async () => {
  const sent = [];
  const s = createActionServer({ forward: async (tool, args) => (sent.push([tool, args]), tool === 'propose_note' ? { ok: true, text: 'card a1b2c3d4 pending approval' } : { ok: false, text: 'rejected: unknown group' }) });
  const ok = (await handleMessage(s, call('propose_note', { text: 'x' }))).result;
  assert.deepEqual(ok, { content: [{ type: 'text', text: 'card a1b2c3d4 pending approval' }], isError: false });
  const no = (await handleMessage(s, call('propose_deadline', { title: 't', due: '2026-12-20', group_id: 'NOPE' }))).result;
  assert.equal(no.isError, true);
  assert.equal(no.content[0].text, 'rejected: unknown group');
  assert.equal(sent.length, 2);
  const list = (await handleMessage(s, rpc(1, 'tools/list'))).result.tools.map((t) => t.name);
  assert.deepEqual(list, ['propose_note', 'propose_deadline', 'propose_reply_draft']);
});

test('both servers speak line-delimited JSON-RPC over real stdio', async () => {
  for (const file of ['read-server.js', 'action-server.js']) {
    const child = spawn(process.execPath, [path.join(ROOT_DIR, 'mcp', file), '--data', DATA], { stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env.PATH } });
    const lines = [];
    child.stdout.setEncoding('utf8');
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
      }
    });
    child.stdin.write('not json\n');
    child.stdin.write(JSON.stringify(rpc(1, 'initialize', {})) + '\n');
    child.stdin.write(JSON.stringify(rpc(2, 'tools/list')) + '\n');
    await new Promise((r) => setTimeout(r, 400));
    child.kill();
    assert.equal(lines[0].error.code, -32700);
    assert.equal(lines[1].id, 1);
    assert.ok(lines[2].result.tools.length >= 3);
  }
});
