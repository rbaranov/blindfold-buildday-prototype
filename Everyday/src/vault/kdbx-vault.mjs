// KeePass vault: the secrets live in a KDBX 4 file that also opens in KeePassXC
// and other KeePass clients with the same master password. Pure JavaScript
// (kdbxweb), no native modules. Each entry is readable by a person: the title
// is the reference, the user name is the service, the password is the value.
import fs from 'node:fs';
import kdbxweb from 'kdbxweb';
import { BlindfoldError } from '../errors.mjs';
import { writeFileAtomic } from '../home.mjs';

const META = 'Blindfold entry';

function credentials(masterPassword) {
  if (typeof masterPassword !== 'string' || masterPassword.length < 8) {
    throw new BlindfoldError('weak_master_password', 'The master password must be at least 8 characters long.');
  }
  return new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString(masterPassword));
}

async function load(file, masterPassword) {
  if (!fs.existsSync(file)) {
    throw new BlindfoldError('no_vault', `No vault file at ${file}.`, 'Run `npm run setup` first.');
  }
  const data = fs.readFileSync(file);
  const creds = credentials(masterPassword);
  try {
    return await kdbxweb.Kdbx.load(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), creds);
  } catch (err) {
    if (err?.code === kdbxweb.Consts.ErrorCodes.InvalidKey) {
      throw new BlindfoldError('wrong_master_password', 'The master password does not open this vault.');
    }
    throw new BlindfoldError('vault_corrupt', `The KeePass file ${file} is not readable. It was left untouched.`,
      'Restore it from a backup; Blindfold never overwrites a vault it cannot open.');
  }
}

async function save(file, db) {
  writeFileAtomic(file, Buffer.from(await db.save()));
}

const text = (field) => (field instanceof kdbxweb.ProtectedValue ? field.getText() : field ?? '');
const find = (db, ref) => db.getDefaultGroup().entries.find((e) => text(e.fields.get('Title')) === ref);

function toEntry(kdbxEntry) {
  const meta = JSON.parse(text(kdbxEntry.fields.get(META)) || '{}');
  const { hasValue, ...rest } = meta;
  return { ...rest, value: hasValue ? text(kdbxEntry.fields.get('Password')) : null };
}

class KdbxVault {
  #file;
  #masterPassword;

  constructor(file, masterPassword) {
    this.#file = file;
    this.#masterPassword = masterPassword;
  }

  // The file is read again on every call: another process may have written it.
  #load() {
    return load(this.#file, this.#masterPassword);
  }

  async get(ref) {
    const found = find(await this.#load(), ref);
    return found ? toEntry(found) : null;
  }

  async set(ref, entry) {
    const db = await this.#load();
    const { value, ...rest } = entry;
    const kdbxEntry = find(db, ref) || db.createEntry(db.getDefaultGroup());
    kdbxEntry.fields.set('Title', ref);
    kdbxEntry.fields.set('UserName', String(entry.service ?? ''));
    kdbxEntry.fields.set('Password', kdbxweb.ProtectedValue.fromString(value ?? ''));
    kdbxEntry.fields.set('Notes', `Managed by Blindfold. Kind: ${entry.kind ?? 'secret'}.${entry.revokedAt ? ' Revoked.' : ''}`);
    kdbxEntry.fields.set(META, JSON.stringify({ ...rest, hasValue: value !== null && value !== undefined }));
    kdbxEntry.times.update();
    await save(this.#file, db);
  }

  async list() {
    return (await this.#load()).getDefaultGroup().entries.map((e) => text(e.fields.get('Title'))).sort();
  }

  async delete(ref) {
    const db = await this.#load();
    const found = find(db, ref);
    if (!found) return false;
    db.remove(found);
    await save(this.#file, db);
    return true;
  }
}

export async function create(file, masterPassword) {
  if (fs.existsSync(file)) {
    throw new BlindfoldError('vault_exists', `A vault already exists at ${file}.`,
      'Open it instead, or move it away yourself if you really want a new one.');
  }
  const db = kdbxweb.Kdbx.create(credentials(masterPassword), 'Blindfold');
  // AES-KDF needs no Argon2 implementation, so there is no extra dependency.
  db.setKdf(kdbxweb.Consts.KdfId.Aes);
  // Removed entries must be gone, not parked in a recycle bin with their values.
  db.meta.recycleBinEnabled = false;
  await save(file, db);
  return new KdbxVault(file, masterPassword);
}

export async function open(file, masterPassword) {
  await load(file, masterPassword); // fail now, with the right error, not on first use
  return new KdbxVault(file, masterPassword);
}
