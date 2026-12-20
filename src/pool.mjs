#!/usr/bin/env node
// Runs a group of commands at once for the CLI, which itself runs one thing
// at a time. It reads one JSON object on stdin:
//
//   { "jobs": N, "children": [{ "command": [...], "cwd": "FOLDER", "env": {...},
//     "unset": [...], "timeout_ms": N, "log": "FILE" }] }
//
// and starts the children in order, at most N at a time. Each child runs in a
// process group of its own, in the folder cwd names (this process's working
// directory when it names none), with this process's environment less the
// names in unset and with env over it, and with its output, stdout and stderr
// together, written to its log file. A child still running at its timeout
// has its process group told to stop (SIGTERM); the others go on. A stop
// signal this process receives goes to every running child's group, and no
// further child starts.
//
// It prints one JSON value a line on stdout: { "started": INDEX, "pid": N }
// when a child starts and { "ended": INDEX } when it ends, so whoever started
// this process can stop the children it leaves behind if it ends early; and,
// when every child has ended, one array as the last line, in the order given:
// { started, status, signal, timed_out, error } for each, with started false
// for a child that never started. A child that cannot be started has its
// error there and the others still run.
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, openSync, readFileSync } from 'node:fs';

// Only an explicitly prompted Cloud eval has a private suffix after the JSON.
// Never pass it to a local agent, a shell, or a non-model job.
import { fileURLToPath } from 'node:url';
const input = readFileSync(0);
const boundary = input.indexOf(0);
const { jobs, children } = JSON.parse(boundary < 0 ? input : input.subarray(0, boundary));
const key = boundary < 0 ? null : input.subarray(boundary + 1);
if (key) {
  const client = fileURLToPath(new URL('./hosted_client.py', import.meta.url));
  if (!key.length || key.length > 318 || key.some(byte => byte < 33 || byte > 126) || children.some(({ command }) =>
    command.at(-7) !== client || command.at(-8) !== '-I' || JSON.parse(command.at(-1)).source !== 'prompt' ||
    JSON.parse(command.at(-2)).cloud?.mode !== 'eval')) process.exit(1);
}

const results = children.map(() => ({ started: false, status: null, signal: null, timed_out: false, error: null }));
const running = new Map();
let next = 0;
let stopping = false;
let printed = false;

// Tells a child's whole process group, or the child alone where a group
// cannot be signalled.
function tell(child, signal) {
  try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, signal); } catch {
    try { child.kill(signal); } catch { /* it has ended */ }
  }
}

const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
// The longest delay a timer takes; a longer one would fire at once.
const LONGEST_TIMER = 2 ** 31 - 1;

function finish() {
  if (printed) return;
  printed = true;
  key?.fill(0);
  say(results);
}

function start() {
  while (!stopping && running.size < Math.max(1, jobs) && next < children.length) {
    const index = next;
    next += 1;
    const { command, cwd, env = {}, unset = [], timeout_ms: timeout, log } = children[index];
    const result = results[index];
    result.started = true;
    let timer = null;
    let ended = false;
    const end = (status, signal, error) => {
      if (ended) return;
      ended = true;
      if (timer) clearTimeout(timer);
      Object.assign(result, { status, signal, error });
      if (error) { try { appendFileSync(log, `${error}\n`); } catch { /* the result still names it */ } }
      if (running.delete(index)) say({ ended: index });
      if (running.size || (next < children.length && !stopping)) start();
      else finish();
    };
    // A recovery-only worker must not receive the prompt pipe, even when
    // the same wave also contains a newly authorized submission.
    const slots = key && JSON.parse(command.at(-2)).checkpoint?.slots;
    const sendKey = key && (!slots || slots.some(slot => !slot.job));
    let child;
    try {
      const output = openSync(log, 'w');
      try {
        child = spawn(command[0], command.slice(1), { stdio: [sendKey ? 'pipe' : 'ignore', output, output], detached: process.platform !== 'win32', windowsHide: true, ...(cwd ? { cwd } : {}),
          env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !unset.includes(key))), ...env } });
      } finally { closeSync(output); }
    } catch (error) {
      end(null, null, error.message);
      continue;
    }
    if (sendKey && child.stdin) {
      // Early child exit is reported by the normal exit/error handlers.
      child.stdin.on('error', () => {});
      child.stdin.end(key);
    }
    running.set(index, child);
    if (child.pid) say({ started: index, pid: child.pid });
    if (timeout > 0) {
      timer = setTimeout(() => {
        result.timed_out = true;
        tell(child, 'SIGTERM');
      }, Math.min(timeout, LONGEST_TIMER));
    }
    child.on('error', (error) => end(null, null, error.message));
    child.on('exit', (status, signal) => end(status, signal, null));
  }
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) {
  process.on(signal, () => {
    stopping = true;
    for (const child of running.values()) tell(child, signal);
    if (!running.size) { finish(); process.exit(1); }
  });
}

if (children.length) start();
else finish();
