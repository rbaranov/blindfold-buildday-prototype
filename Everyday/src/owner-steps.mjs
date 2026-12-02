// The owner's record of steps only a person can do (identity verification, a
// captcha, a payment card). A recipe declares such steps; the owner marks each
// as done here once it is finished at the provider:
//
//   { "acmepay": { "business-verification": "2026-12-02T10:00:00.000Z" } }
//
// The file lives in the Blindfold home and holds no secret, so it needs no
// master password. It is a record, not a barrier: nothing here stops a process
// with the owner's file permissions from writing it. What enforces a step is
// the provider, which refuses until the person has really done it.
import fs from 'node:fs';
import path from 'node:path';
import { BlindfoldError } from './errors.mjs';
import { homeDir, writeFileAtomic } from './home.mjs';

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function ownerStepsFile(home = homeDir()) {
  return path.join(home, 'owner-steps.json');
}

/** The whole record. A missing file is an empty record; an unreadable one is an error, never "done". */
export function readOwnerSteps(home = homeDir()) {
  const file = ownerStepsFile(home);
  if (!fs.existsSync(file)) return {};
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    record = null;
  }
  if (!isRecord(record)) {
    throw new BlindfoldError('bad_owner_steps', `${file} is not a valid record of the owner's steps.`,
      'The owner fixes or deletes the file, then marks the finished steps again with `npm run owner-step -- done <service> <id>`.');
  }
  return record;
}

/** True only when the record holds a time for exactly this service and step. */
export function isStepDone(record, service, id) {
  if (!isRecord(record) || !Object.hasOwn(record, service)) return false;
  const steps = record[service];
  return isRecord(steps) && Object.hasOwn(steps, id) && typeof steps[id] === 'string' && steps[id].length > 0;
}

/** Mark one step as done now. Returns the time that was stored. */
export function markOwnerStep(home, service, id) {
  for (const [what, value] of [['service', service], ['id', id]]) {
    if (typeof value !== 'string' || !NAME.test(value)) {
      throw new BlindfoldError('bad_input', `"${what}" may contain only lowercase letters, digits and hyphens.`,
        'Run `npm run owner-step -- list` to see the declared steps.');
    }
  }
  const record = readOwnerSteps(home);
  const steps = Object.hasOwn(record, service) && isRecord(record[service]) ? record[service] : {};
  const at = new Date().toISOString();
  fs.mkdirSync(home, { recursive: true });
  writeFileAtomic(ownerStepsFile(home), `${JSON.stringify({ ...record, [service]: { ...steps, [id]: at } }, null, 2)}\n`);
  return at;
}
