#!/usr/bin/env node
// Zero-dependency lint: syntax check of every .js file plus repository hygiene rules.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skip = new Set(['node_modules', '.git', 'state', 'coverage']);
const walk = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    skip.has(e.name) ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)],
  );
const files = walk(root);
const problems = [];

for (const f of files.filter((x) => x.endsWith('.js'))) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    problems.push(`${path.relative(root, f)}: syntax error\n${e.stderr}`);
  }
}

// Built from parts so this file does not flag itself.
const RULES = [
  [new RegExp('\\u2014'), 'em dash (use a comma, colon or full stop)'],
  [new RegExp('/' + 'Users/|/' + 'home/[a-z]'), 'absolute local path'],
  [new RegExp('\\d{8,10}' + ':[A-Za-z0-9_-]{35}'), 'Telegram bot token shape'],
  [new RegExp('AGE-SECRET' + '-KEY-1'), 'age secret key'],
];
const TEXT = /\.(js|json|md|yml|yaml|toml|service|svg|tape|txt|example)$|^\.[a-z]+$|LICENSE$/;
for (const f of files.filter((x) => TEXT.test(path.basename(x)))) {
  const src = fs.readFileSync(f, 'utf8');
  for (const [re, what] of RULES) {
    // The gitleaks config describes secret shapes on purpose.
    if (path.basename(f) === '.gitleaks.toml' && /key|token/.test(what)) continue;
    if (re.test(src)) problems.push(`${path.relative(root, f)}: ${what}`);
  }
}

if (problems.length) {
  process.stderr.write(problems.join('\n') + '\n');
  process.exit(1);
}
process.stdout.write(`lint ok: ${files.filter((x) => x.endsWith('.js')).length} JS files, ${files.length} files scanned\n`);
