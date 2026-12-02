// The Blindfold home: owner configuration, the vault and the session key.
// It lives outside the agent's workspace (default ~/.blindfold).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BlindfoldError } from './errors.mjs';

export function homeDir() {
  return process.env.BLINDFOLD_HOME || path.join(os.homedir(), '.blindfold');
}

export function paths(home = homeDir()) {
  return {
    home,
    config: path.join(home, 'config.json'),
    vault: path.join(home, 'vault.json'),
    sessionKey: path.join(home, 'session.key'),
    audit: path.join(home, 'audit.jsonl'),
    logs: path.join(home, 'logs'),
    data: path.join(home, 'data'),
  };
}

export function loadConfig(home = homeDir()) {
  const p = paths(home);
  if (!fs.existsSync(p.config)) {
    throw new BlindfoldError('not_set_up', `No Blindfold configuration at ${p.config}.`,
      'Run `npm run setup` in the Blindfold project folder first.');
  }
  try {
    return JSON.parse(fs.readFileSync(p.config, 'utf8'));
  } catch {
    throw new BlindfoldError('bad_config', `${p.config} is not valid JSON.`,
      'Fix the file or run `npm run setup` again.');
  }
}

export function loadSessionKey(home = homeDir()) {
  const p = paths(home);
  if (!fs.existsSync(p.sessionKey)) {
    throw new BlindfoldError('vault_locked', 'The vault is locked: there is no session key.',
      'The owner unlocks it with `npm run setup` (or `npm run setup -- --unlock`).');
  }
  const key = Buffer.from(fs.readFileSync(p.sessionKey, 'utf8').trim(), 'hex');
  if (key.length !== 32) {
    throw new BlindfoldError('vault_locked', 'The session key file is damaged.',
      'Unlock the vault again with `npm run setup -- --unlock`.');
  }
  return key;
}

export function writeFileAtomic(file, content, mode = 0o600) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}
