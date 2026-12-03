// Spawns the model CLI with the read-only profile, reads its stream-json output, and enforces
// timeout, turn cap, concurrency cap and queue length. Every error carries the real cause as a code.
import { spawn } from 'node:child_process';
import { assertReadOnlyProfile } from './profile.js';
import { scrub } from '../log.js';

export class RunnerError extends Error {
  /** @param {string} code @param {string} [detail] */
  constructor(code, detail = '') {
    super(detail ? `${code}: ${scrub(detail)}` : code);
    this.code = code;
  }
}

/** Environment variables copied from the parent. The Telegram token is never among them. */
export const ENV_ALLOWLIST = Object.freeze(['PATH', 'HOME', 'LANG', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'XDG_CONFIG_HOME']);

/** @param {NodeJS.ProcessEnv} parent @param {string} timeZone @param {Record<string, string>} [extra] */
export function childEnv(parent, timeZone, extra = {}) {
  /** @type {Record<string, string>} */
  const env = { TZ: timeZone, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  for (const k of ENV_ALLOWLIST) if (parent[k]) env[k] = String(parent[k]);
  return { ...env, ...extra };
}

/**
 * @param {{command: string, prefixArgs?: string[], concurrency: number, queue: number, timeoutMs: number,
 *          maxTurns: number, spawnImpl?: typeof spawn, killGraceMs?: number}} opts
 */
export function createRunner({ command, prefixArgs = [], concurrency, queue, timeoutMs, maxTurns, spawnImpl = spawn, killGraceMs = 2000 }) {
  let active = 0;
  /** @type {Array<() => void>} */
  const waiting = [];

  async function acquire() {
    if (active < concurrency) {
      active++;
      return;
    }
    if (waiting.length >= queue) throw new RunnerError('QUEUE_FULL', `${waiting.length} requests already waiting`);
    await new Promise((resolve) => waiting.push(() => resolve(undefined)));
  }
  function release() {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }

  /**
   * @param {{argv: string[], stdin: string, env: Record<string, string>, cwd: string,
   *          onEvent?: (e: {type: string, name?: string, input?: unknown}) => void}} o
   * @returns {Promise<{text: string, toolCalls: number}>}
   */
  async function run({ argv, stdin, env, cwd, onEvent = () => {} }) {
    assertReadOnlyProfile(argv); // fail closed before anything is spawned
    await acquire();
    try {
      return await spawnOnce({ argv, stdin, env, cwd, onEvent });
    } finally {
      release();
    }
  }

  function spawnOnce({ argv, stdin, env, cwd, onEvent }) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawnImpl(command, [...prefixArgs, ...argv], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        reject(new RunnerError('SPAWN_FAILED', String(/** @type {any} */ (e).code ?? e)));
        return;
      }
      let buf = '';
      let stderr = '';
      let toolCalls = 0;
      /** @type {any} */
      let result = null;
      /** @type {RunnerError|null} */
      let failure = null;

      const kill = (code, detail) => {
        if (!failure) failure = new RunnerError(code, detail);
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), killGraceMs).unref();
      };
      const timer = setTimeout(() => kill('TIMEOUT', `no result after ${timeoutMs} ms`), timeoutMs);

      const onLine = (line) => {
        if (!line.trim()) return;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          return; // non-JSON noise is ignored, never shown to the owner
        }
        if (ev.type === 'assistant') {
          for (const block of ev.message?.content ?? []) {
            if (block.type === 'tool_use') {
              toolCalls++;
              onEvent({ type: 'tool_use', name: block.name, input: block.input });
              if (toolCalls > maxTurns) kill('TOO_MANY_TURNS', `more than ${maxTurns} tool calls`);
            }
          }
        } else if (ev.type === 'result') {
          result = ev;
        }
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          onLine(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d) => {
        stderr = (stderr + d).slice(-2000);
      });
      child.on('error', (e) => {
        failure ??= new RunnerError('SPAWN_FAILED', String(/** @type {any} */ (e).code ?? e.message));
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (buf) onLine(buf);
        if (failure) return reject(failure);
        if (result && !result.is_error && result.subtype === 'success') {
          return resolve({ text: String(result.result ?? ''), toolCalls });
        }
        if (result) return reject(new RunnerError('MODEL_ERROR', String(result.subtype ?? 'error')));
        const tail = stderr.trim().split('\n').slice(-3).join(' | ').slice(-300);
        reject(new RunnerError(signal ? `KILLED_${signal}` : `EXIT_${code}`, tail || 'no result event'));
      });
      child.stdin.on('error', () => {}); // the child may exit before reading stdin
      child.stdin.end(stdin);
    });
  }

  return {
    run,
    get active() {
      return active;
    },
    get waiting() {
      return waiting.length;
    },
  };
}
