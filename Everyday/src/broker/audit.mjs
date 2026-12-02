// Append-only log of everything Blindfold did for the agent. It records names,
// references and outcomes, never values.
import fs from 'node:fs';
import path from 'node:path';

export class AuditLog {
  #file;

  constructor(file) {
    this.#file = file;
  }

  record(tool, args, outcome) {
    if (!this.#file) return;
    fs.mkdirSync(path.dirname(this.#file), { recursive: true });
    const line = JSON.stringify({ time: new Date().toISOString(), tool, args, outcome });
    fs.appendFileSync(this.#file, line + '\n', { mode: 0o600 });
  }
}
