#!/usr/bin/env node
// Runs `tg-agent demo` with colours forced and renders its real output to docs/assets/demo.svg.
// Zero dependencies: a tiny ANSI (SGR) parser and a hand-written SVG terminal frame.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = execFileSync(process.execPath, [path.join(root, 'bin', 'tg-agent.js'), 'demo'], {
  env: { ...process.env, FORCE_COLOR: '1' },
  encoding: 'utf8',
});
fs.writeFileSync(path.join(root, 'docs', 'assets', 'demo.ansi.txt'), out.replace(/\x1b\[[0-9;]*m/g, ''));

const PALETTE = { 31: '#f87171', 32: '#4ade80', 33: '#fbbf24', 35: '#e879f9', 36: '#22d3ee' };
const FG = '#e2e8f0';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Normalise run-specific values (random card ids and keys) so the asset is stable between runs.
const ids = new Map();
const keys = new Map();
const stable = (s) =>
  s
    .replace(/\b[0-9a-f]{8}\b/g, (m) => {
      if (!ids.has(m)) ids.set(m, ['a1b2c3d4', 'e5f6a7b8', 'c9d0e1f2', 'b3a4c5d6', 'f7e8d9c0'][ids.size] ?? m);
      return ids.get(m);
    })
    .replace(/Key ([0-9a-f]{12})/g, (_, k) => {
      if (!keys.has(k)) keys.set(k, ['3f9c1e7a52d0', '8b2d4f6a1c3e', '5e7a9c1b3d2f', 'd4c6e8a0b2f1'][keys.size] ?? k);
      return `Key ${keys.get(k)}`;
    });

const lines = stable(out).replace(/\n+$/, '').split('\n');
const LH = 18;
const CW = 7.8;
const width = Math.ceil(Math.max(...lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').length)) * CW) + 40;
const height = lines.length * LH + 60;
const rows = lines.map((line, i) => {
  const spans = [];
  let fill = FG;
  let bold = false;
  let dim = false;
  for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
    const m = /^\x1b\[([0-9;]*)m$/.exec(part);
    if (m) {
      for (const code of m[1].split(';').map(Number)) {
        if (code === 0) [fill, bold, dim] = [FG, false, false];
        else if (code === 1) bold = true;
        else if (code === 2) dim = true;
        else if (PALETTE[code]) fill = PALETTE[code];
      }
    } else if (part) {
      const attrs = [`fill="${dim ? '#94a3b8' : fill}"`, bold ? 'font-weight="700"' : ''].filter(Boolean).join(' ');
      spans.push(`<tspan ${attrs}>${esc(part)}</tspan>`);
    }
  }
  return `<text x="20" y="${48 + i * LH}" xml:space="preserve">${spans.join('')}</text>`;
});
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Terminal output of npm run demo">
<rect width="100%" height="100%" rx="10" fill="#0f172a"/>
<circle cx="20" cy="16" r="5" fill="#f87171"/><circle cx="36" cy="16" r="5" fill="#fbbf24"/><circle cx="52" cy="16" r="5" fill="#4ade80"/>
<text x="${width / 2}" y="20" fill="#94a3b8" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="12" text-anchor="middle">npm run demo</text>
<g font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="13">
${rows.join('\n')}
</g>
</svg>
`;
fs.writeFileSync(path.join(root, 'docs', 'assets', 'demo.svg'), svg);
process.stdout.write(`docs/assets/demo.svg: ${lines.length} lines, ${svg.length} bytes\n`);
