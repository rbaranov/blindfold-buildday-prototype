// Test fixture, deliberately bad: it answers every call correctly but keeps the
// values in a plain JSON file. The contract must catch it. Never copy this.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BlindfoldError } from '../../src/errors.mjs';
import { writeFileAtomic } from '../../src/home.mjs';

const FORMAT = 'cleartext-fixture';
const verifier = (masterPassword, salt) => crypto.scryptSync(masterPassword, salt, 32).toString('hex');

function read(file) {
  if (!fs.existsSync(file)) throw new BlindfoldError('no_vault', `No vault file at ${file}.`);
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new BlindfoldError('vault_corrupt', `The vault file ${file} is not readable. It was left untouched.`);
  }
  if (doc?.format !== FORMAT) throw new BlindfoldError('vault_corrupt', `The vault file ${file} has an unknown format.`);
  return doc;
}

function handle(file) {
  const write = (doc) => writeFileAtomic(file, JSON.stringify(doc, null, 2));
  return {
    async get(ref) {
      return read(file).entries[ref] ?? null;
    },
    async set(ref, entry) {
      const doc = read(file);
      doc.entries[ref] = entry;
      write(doc);
    },
    async list() {
      return Object.keys(read(file).entries).sort();
    },
    async delete(ref) {
      const doc = read(file);
      if (!(ref in doc.entries)) return false;
      delete doc.entries[ref];
      write(doc);
      return true;
    },
  };
}

function strong(masterPassword) {
  if (typeof masterPassword !== 'string' || masterPassword.length < 8) {
    throw new BlindfoldError('weak_master_password', 'The master password must be at least 8 characters long.');
  }
}

export async function create(file, masterPassword) {
  if (fs.existsSync(file)) throw new BlindfoldError('vault_exists', `A vault already exists at ${file}.`);
  strong(masterPassword);
  const salt = crypto.randomBytes(16).toString('hex');
  writeFileAtomic(file, JSON.stringify({ format: FORMAT, salt, verifier: verifier(masterPassword, salt), entries: {} }, null, 2));
  return handle(file);
}

export async function open(file, masterPassword) {
  const doc = read(file);
  strong(masterPassword);
  if (verifier(masterPassword, doc.salt) !== doc.verifier) {
    throw new BlindfoldError('wrong_master_password', 'The master password does not open this vault.');
  }
  return handle(file);
}
