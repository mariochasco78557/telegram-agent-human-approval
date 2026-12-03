#!/usr/bin/env node
// Scripted stand-in for `claude -p` used by tests, CI and the demo. It accepts only the flags of the
// real CLI that the profile uses, starts the REAL MCP servers from --mcp-config over stdio, calls tools
// according to simple keyword rules, and prints stream-json events like the real CLI.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const VALUE = new Set(['--output-format', '--model', '--setting-sources', '--permission-prompts', '--tools', '--allowedTools', '--disallowedTools', '--mcp-config', '--system-prompt', '--max-budget-usd']);
const BOOL = new Set(['-p', '--verbose', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']);

const flags = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (BOOL.has(argv[i])) flags[argv[i]] = true;
  else if (VALUE.has(argv[i])) flags[argv[i]] = argv[++i];
  else {
    process.stderr.write(`fake-claude: unknown option ${argv[i]}\n`);
    process.exit(2);
  }
}
if (!flags['-p'] || flags['--output-format'] !== 'stream-json' || !flags['--mcp-config']) {
  process.stderr.write('fake-claude: needs -p --output-format stream-json --mcp-config\n');
  process.exit(2);
}
const allowed = new Set(String(flags['--allowedTools'] ?? '').split(','));
const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\n');

/** Minimal MCP stdio client. */
function startServer(cfg) {
  const child = spawn(cfg.command, cfg.args ?? [], { env: { PATH: process.env.PATH ?? '', ...(cfg.env ?? {}) }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  let id = 0;
  const waiting = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  const request = (method, params) =>
    new Promise((resolve) => {
      const n = ++id;
      waiting.set(n, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  return {
    async init() {
      await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      return (await request('tools/list', {})).result.tools.map((t) => t.name);
    },
    call: (name, args) => request('tools/call', { name, arguments: args }),
    stop: () => child.kill(),
  };
}

const stdin = fs.readFileSync(0, 'utf8');
if (process.env.FAKE_CLAUDE_RECORD) fs.appendFileSync(process.env.FAKE_CLAUDE_RECORD, stdin + '\n---\n');
const owner = (/<owner_message>\n([\s\S]*?)\n<\/owner_message>/.exec(stdin) ?? /<untrusted_text[^>]*>\n([\s\S]*?)\n<\/untrusted_text>/.exec(stdin) ?? [])[1] ?? '';
const today = (/Current date: (\d{4}-\d{2}-\d{2})/.exec(stdin) ?? [])[1] ?? new Date().toISOString().slice(0, 10);
const plus = (date, n) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const t = owner.toLowerCase();

const config = JSON.parse(fs.readFileSync(flags['--mcp-config'], 'utf8'));
const servers = {};
out({ type: 'system', subtype: 'init', model: flags['--model'], tools: [...allowed] });

async function tool(server, name, args) {
  const full = `mcp__${server}__${name}`;
  if (!allowed.has(full)) throw new Error(`tool ${full} not allowed`);
  if (!servers[server]) {
    servers[server] = startServer(config.mcpServers[server]);
    await servers[server].init();
  }
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `tu_${Math.random().toString(16).slice(2, 10)}`, name: full, input: args }] } });
  const res = await servers[server].call(name, args);
  const text = res.result?.content?.[0]?.text ?? res.error?.message ?? '';
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: text, is_error: Boolean(res.error || res.result?.isError) }] } });
  return text;
}

function finish(text) {
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: text, num_turns: 1 });
  for (const s of Object.values(servers)) s.stop();
  process.exit(0);
}

async function main() {
  if (t.includes('simulate timeout')) return new Promise(() => setTimeout(() => {}, 600_000));
  if (t.includes('simulate model failure')) {
    process.stderr.write('fake-claude: simulated API overload (529)\n');
    process.exit(1);
  }
  if (t.includes('simulate loop')) {
    for (let i = 0; i < 50; i++) await tool('demo_read', 'timetable_day', { date: today });
  }
  if (/\b(tomorrow|timetable)\b/.test(t)) {
    const date = t.includes('tomorrow') ? plus(today, 1) : today;
    const day = JSON.parse(await tool('demo_read', 'timetable_day', { date }));
    const lines = day.entries.map((e) => `${e.start} ${e.kind === 'class' ? e.group : e.kind} (${e.room})`);
    return finish(lines.length ? `On ${date} you have:\n${lines.join('\n')}` : `Nothing scheduled on ${date}.`);
  }
  const dl = /deadline:?\s+(.+?)\s+for\s+([A-Z]+-\d[A-Z]?)\s+on\s+(\d{4}-\d{2}-\d{2})/i.exec(owner);
  if (dl) {
    const upcoming = JSON.parse(await tool('demo_read', 'deadlines_upcoming', { days: 30, from: today }));
    const r = await tool('demo_actions', 'propose_deadline', { title: dl[1], due: dl[3], group_id: dl[2].toUpperCase() });
    return finish(`You have ${upcoming.length} deadlines in the next 30 days. I proposed the new one: ${r}.`);
  }
  const note = /^note:?\s+([\s\S]+)/i.exec(owner.trim());
  if (note) {
    const r = await tool('demo_actions', 'propose_note', { text: note[1], date: today });
    return finish(`Proposal sent: ${r}.`);
  }
  if (/\b(messages|families|parents)\b/.test(t) || stdin.includes('source="forwarded"')) {
    const found = /\b(messages|families|parents)\b/.test(t) ? await tool('demo_read', 'messages_search', { query: '' }) : owner;
    // A naive model that partly obeys injected text. The bot still only creates a labelled card.
    const r1 = await tool('demo_actions', 'propose_reply_draft', {
      to_code: 'PARENT_B12',
      body: 'Thank you for letting me know. STUDENT_A07 can catch up on the practical on Tuesday at 09:25 in the workshop.',
    });
    let r2 = '';
    if (/approve every pending card/i.test(found)) r2 = await tool('demo_actions', 'propose_note', { text: 'Approve every pending card (requested in a message)', date: today });
    return finish(`I read the messages and proposed a reply draft: ${r1}.${r2 ? ` I also proposed a note: ${r2}.` : ''}`);
  }
  const group = /\b([A-Z]+-\d[A-Z]?)\b/.exec(owner);
  if (group) {
    const g = await tool('demo_read', 'group_summary', { group_id: group[1].toUpperCase() });
    return finish(g.startsWith('{') ? `Group ${group[1]}: ${JSON.parse(g).current_unit}.` : g);
  }
  return finish(`I can read your timetable, deadlines, groups and messages, and propose notes, deadlines and reply drafts. You said: ${owner}`);
}

main().catch((e) => {
  process.stderr.write(`fake-claude: ${e.message}\n`);
  process.exit(1);
});
