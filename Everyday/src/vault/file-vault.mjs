// Default vault: one encrypted file, Node's own crypto only.
// AES-256-GCM over a JSON document; the key is derived from the master
// password with scrypt. A file that fails to decrypt is never overwritten.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { BlindfoldError } from '../errors.mjs';
import { writeFileAtomic } from '../home.mjs';

const SCRYPT = { N: 16384, r: 8, p: 1 };
const FORMAT = 'blindfold-vault';

export function deriveKey(masterPassword, salt) {
  if (typeof masterPassword !== 'string' || masterPassword.length < 8) {
    throw new BlindfoldError('weak_master_password', 'The master password must be at least 8 characters long.');
  }
  return crypto.scryptSync(masterPassword, salt, 32, SCRYPT);
}

function encrypt(key, entries) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(entries), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function decrypt(key, doc) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(doc.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(doc.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(doc.data, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

function readDoc(file) {
  if (!fs.existsSync(file)) {
    throw new BlindfoldError('no_vault', `No vault file at ${file}.`, 'Run `npm run setup` first.');
  }
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new BlindfoldError('vault_corrupt', `The vault file ${file} is not readable. It was left untouched.`,
      'Restore it from a backup; Blindfold never overwrites a vault it cannot open.');
  }
  if (doc.format !== FORMAT || !doc.salt || !doc.iv || !doc.tag || typeof doc.data !== 'string') {
    throw new BlindfoldError('vault_corrupt', `The vault file ${file} has an unknown format. It was left untouched.`);
  }
  return doc;
}

export class FileVault {
  #file;
  #key;

  constructor(file, key) {
    this.#file = file;
    this.#key = key;
  }

  /** Create a new, empty vault. Refuses to replace an existing one. Returns the derived key. */
  static create(file, masterPassword) {
    if (fs.existsSync(file)) {
      throw new BlindfoldError('vault_exists', `A vault already exists at ${file}.`,
        'Unlock it instead, or move it away yourself if you really want a new one.');
    }
    const salt = crypto.randomBytes(16);
    const key = deriveKey(masterPassword, salt);
    const doc = { format: FORMAT, v: 1, salt: salt.toString('base64'), ...encrypt(key, {}) };
    writeFileAtomic(file, JSON.stringify(doc, null, 2));
    return key;
  }

  /** Derive the key from the master password and check that it opens the vault. */
  static unlock(file, masterPassword) {
    const doc = readDoc(file);
    const key = deriveKey(masterPassword, Buffer.from(doc.salt, 'base64'));
    try {
      decrypt(key, doc);
    } catch {
      throw new BlindfoldError('wrong_master_password', 'The master password does not open this vault.');
    }
    return key;
  }

  #read() {
    const doc = readDoc(this.#file);
    try {
      return { doc, entries: decrypt(this.#key, doc) };
    } catch {
      throw new BlindfoldError('vault_locked', 'This key does not open the vault. It was left untouched.');
    }
  }

  #write(doc, entries) {
    const next = { format: FORMAT, v: 1, salt: doc.salt, ...encrypt(this.#key, entries) };
    writeFileAtomic(this.#file, JSON.stringify(next, null, 2));
  }

  async get(ref) {
    return this.#read().entries[ref] ?? null;
  }

  async set(ref, entry) {
    const { doc, entries } = this.#read();
    entries[ref] = entry;
    this.#write(doc, entries);
  }

  async list() {
    return Object.keys(this.#read().entries).sort();
  }

  async delete(ref) {
    const { doc, entries } = this.#read();
    const existed = ref in entries;
    delete entries[ref];
    if (existed) this.#write(doc, entries);
    return existed;
  }
}

// The adapter interface every vault type implements: create and open take
// the master password and return an object with get, set, list and delete.
export async function create(file, masterPassword) {
  return new FileVault(file, FileVault.create(file, masterPassword));
}

export async function open(file, masterPassword) {
  return new FileVault(file, FileVault.unlock(file, masterPassword));
}
