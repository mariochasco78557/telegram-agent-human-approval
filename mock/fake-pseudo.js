#!/usr/bin/env node
// Stand-in for `pseudo serve --stdio` (sibling repo llm-pii-pseudonymizer) with a two-entry fictional
// roster. Same JSON-lines protocol as src/privacy-bridge.js. For tests and the demo only.
import crypto from 'node:crypto';

const ROSTER = [
  ['Robin Ashgrove', '[STUDENT_A07]'],
  ['Tamsin Vell', '[PARENT_B12]'],
];
const scopes = new Map();
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const req = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    let res;
    if (req.op === 'redact') {
      let text = String(req.text);
      const used = [];
      for (const [name, code] of ROSTER) {
        if (text.includes(name)) {
          text = text.split(name).join(code);
          used.push([name, code]);
        }
      }
      const request_id = crypto.randomUUID();
      scopes.set(request_id, used);
      res = { id: req.id, ok: true, text, request_id };
    } else if (req.op === 'restore') {
      const scope = scopes.get(req.request_id);
      if (!scope) res = { id: req.id, ok: false, error: 'unknown request_id' };
      else {
        let text = String(req.text);
        for (const [name, code] of scope) text = text.split(code).join(name);
        res = { id: req.id, ok: true, text };
      }
    } else res = { id: req.id, ok: false, error: 'unknown op' };
    process.stdout.write(JSON.stringify(res) + '\n');
  }
});
