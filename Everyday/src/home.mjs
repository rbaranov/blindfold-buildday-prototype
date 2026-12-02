// The Blindfold home: owner configuration and the encrypted vault file.
// It lives outside the agent's workspace (default ~/.blindfold).
// There is no key in it: the vault key exists only in the memory of the
// running broker process.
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
    broker: path.join(home, 'broker.json'),
    run: path.join(home, 'run'),
    audit: path.join(home, 'audit.jsonl'),
    logs: path.join(home, 'logs'),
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

/** Where the vault file is and which adapter opens it. */
export function vaultSpec(home, config) {
  const spec = config.vault || { type: 'file', file: 'vault.json' };
  if (spec.type === 'module') {
    // A third-party adapter: the pinned module, its options and an optional
    // local file (a name in the Blindfold home, or an absolute path).
    return {
      type: 'module',
      module: spec.module,
      sha256: spec.sha256,
      file: typeof spec.file === 'string' ? path.resolve(home, spec.file) : undefined,
      options: spec.options ?? {},
    };
  }
  return { type: spec.type, file: path.resolve(home, spec.file) };
}

export function writeFileAtomic(file, content, mode = 0o600) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}
