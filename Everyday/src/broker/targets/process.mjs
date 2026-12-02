// Delivery target "process": start a command the owner declared, with secret
// values in its environment. The agent never chooses the command and never
// receives the raw output: stdout and stderr go to a log file.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BlindfoldError } from '../../errors.mjs';

const children = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.on('exit', () => {
  for (const child of children.values()) child.kill();
});

export function logFile(logsDir, name) {
  return path.join(logsDir, `${name}.log`);
}

async function healthy(def) {
  try {
    const res = await fetch(`http://127.0.0.1:${def.port}${def.health || '/health'}`, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function stop(name) {
  const child = children.get(name);
  if (!child) return;
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([gone, sleep(3000)]);
  children.delete(name);
}

/** The parent's environment without anything that belongs to Blindfold itself. */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BLINDFOLD_')));
}

export async function start(name, def, secretEnv, logsDir, runDir = null) {
  await stop(name);
  if (await healthy(def)) {
    throw new BlindfoldError('port_in_use', `Something already answers on port ${def.port}, where target "${name}" must start.`,
      'Stop that process, or change the port of the target in the Blindfold configuration.');
  }
  fs.mkdirSync(logsDir, { recursive: true });
  if (runDir) {
    // Proxy mode only: a record of exactly what the application was given, so the
    // owner (and the leak scan) can verify that it holds stand-ins, not real values.
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, `${name}.env.json`), JSON.stringify(secretEnv, null, 2), { mode: 0o600 });
  }
  const fd = fs.openSync(logFile(logsDir, name), 'a');
  const command = def.command === 'node' ? process.execPath : def.command;
  let child;
  try {
    child = spawn(command, def.args || [], {
      cwd: def.cwd,
      env: { ...cleanEnv(), ...(def.env || {}), PORT: String(def.port), ...secretEnv },
      stdio: ['ignore', fd, fd],
      windowsHide: true,
    });
  } finally {
    fs.closeSync(fd);
  }
  // The pid, so the owner can inspect the process the way the OS shows it.
  if (runDir && child.pid) fs.writeFileSync(path.join(runDir, `${name}.pid`), String(child.pid), { mode: 0o600 });
  let exited = false;
  let spawnError = null;
  child.once('exit', () => { exited = true; if (children.get(name) === child) children.delete(name); });
  child.once('error', (err) => { spawnError = err; exited = true; });
  children.set(name, child);

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (spawnError) {
      throw new BlindfoldError('target_failed', `Target "${name}" could not be started: ${spawnError.code || 'spawn error'}.`,
        'Check the command and folder of the target in the Blindfold configuration.');
    }
    if (exited) {
      throw new BlindfoldError('target_failed', `Target "${name}" exited right after start.`,
        'Call target_status to read its (redacted) log.');
    }
    if (await healthy(def)) return { status: 'running', health: 'ok', port: def.port };
    await sleep(150);
  }
  await stop(name);
  throw new BlindfoldError('target_unhealthy', `Target "${name}" did not answer its health check within 15 seconds.`,
    'Call target_status to read its (redacted) log.');
}

export async function status(name, def, logsDir) {
  const file = logFile(logsDir, name);
  const log = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(-25).join('\n') : '';
  const up = await healthy(def);
  return { status: up ? 'running' : 'stopped', health: up ? 'ok' : 'no answer', port: def.port, log };
}
