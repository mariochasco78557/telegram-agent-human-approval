// Terminal view of a scenario: the owner's phone on the left, what the system did underneath.

/** @param {{color: boolean, write?: (s: string) => void}} o */
export function createPrinter({ color, write = (s) => process.stdout.write(s) }) {
  const c = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const dim = c('2');
  const bold = c('1');
  const cyan = c('36');
  const green = c('32');
  const yellow = c('33');
  const magenta = c('35');
  const red = c('31');
  const pad = (label) => label.padEnd(9);
  const indent = (text, first, rest = ' '.repeat(11)) =>
    String(text)
      .split('\n')
      .map((l, i) => (i === 0 ? first : rest) + l)
      .join('\n');

  const buttons = (markup) => {
    const row = markup?.inline_keyboard?.[0];
    return row?.length ? '\n' + ' '.repeat(11) + row.map((b) => bold(`[ ${b.text} ]`)).join(' ') : '';
  };

  return {
    header(title) {
      write(`${bold(title)}\n${dim('All data is fictional. No network, no API keys.')}\n`);
    },
    event(e) {
      if (e.src === 'comment') return write(`\n${yellow('## ' + e.text)}\n`);
      if (e.src === 'owner' && e.kind === 'say') {
        const who = e.fromId === 100000001 ? cyan(pad('you')) : red(pad('stranger'));
        return write(indent(`${e.forwarded ? dim('(forwarded) ') : ''}${e.text}`, `${who}> `) + '\n');
      }
      if (e.src === 'owner' && e.kind === 'tap') {
        const action = { a: 'Approve', e: 'Edit', r: 'Reject', t: 'Retry' }[String(e.data).split(':')[2]] ?? 'Retry';
        return write(`${cyan(pad('you'))}  taps ${bold(`[ ${action} ]`)}\n`);
      }
      if (e.src === 'trace' && e.type === 'tool_use') {
        const name = String(e.name).replace(/^mcp__/, '').replace('__', '.');
        const args = JSON.stringify(e.input);
        return write(dim(`${pad('  model')}  tool ${name} ${args.length > 70 ? args.slice(0, 67) + '...' : args}`) + '\n');
      }
      if (e.src === 'trace' && e.type === 'taint') return write(magenta(`${pad('  guard')}  turn tainted: ${e.reason}`) + '\n');
      if (e.src === 'trace' && e.type === 'fallback') return write(magenta(`${pad('  guard')}  fallback answer (${e.code})`) + '\n');
      if (e.src === 'bot' && e.kind === 'answer') return write(`${green(pad('bot'))}  ${dim('popup:')} ${e.text}\n`);
      if (e.src === 'bot' && e.kind === 'send') return write(indent(e.text, `${green(pad('bot'))}< `) + buttons(e.markup) + '\n');
      if (e.src === 'bot' && e.kind === 'edit') {
        const last = String(e.text).split('\n').at(-1);
        return write(`${green(pad('bot'))}  ${dim('card edited:')} ${last}${buttons(e.markup)}\n`);
      }
      if (e.src === 'sink') return write(dim(`${pad('  disk')}  sinks: ${JSON.stringify(e.counts)}`) + '\n');
      if (e.src === 'ledger') return write(dim(`${pad('  disk')}  ledger: ${e.starts} start, ${e.commits} commit`) + '\n');
    },
    footer(res) {
      write(res.ok ? `\n${green(bold('PASS'))} every check in the scenario held.\n` : `\n${red(bold('FAIL'))}\n${res.failures.join('\n')}\n`);
    },
  };
}
