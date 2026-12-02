// The vault adapter contract as code: what the broker relies on, for every
// adapter, built in or third party. The unit tests run it for the built-in
// adapters; `npm run check-vault -- <module>` runs it for any adapter module.
//
//   const results = await checkVaultAdapter(adapterModule, { makeFile, options });
//   // -> [{ name, ok, detail, skipped? }, ...]
//
// `adapterModule` has create(file, masterPassword, options) and
// open(file, masterPassword, options); it may also export
// `storage = 'remote'` to say that its secrets are not in a local file.
// `makeFile()` returns a path that does not exist yet, each time a new one in
// a folder of its own. The function never throws and never puts a secret value
// into a detail.
import fs from 'node:fs';
import path from 'node:path';

const PASSWORD = 'correct horse battery';
const WRONG_PASSWORD = 'wrong password!';
const WEAK_PASSWORD = 'short';
const SECRET = 'tok_live_1234567890abcdef';
const SECOND_SECRET = 'second-value-000000';
const REF = 'vault://svc/token';
const OTHER_REF = 'vault://svc/another';
const GARBAGE = Buffer.from('this is not a vault');

const entry = () => ({ ref: REF, service: 'svc', kind: 'api_token', value: SECRET, scopes: ['a', 'b'], revokedAt: null });
const otherEntry = () => ({ ...entry(), ref: OTHER_REF, value: SECOND_SECRET });

const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
  }
  return value;
}

/** Thrown by a check to report a failure with a readable reason. */
class Failed extends Error {}

function expect(condition, reason) {
  if (!condition) throw new Failed(reason);
}

/** The promise must reject with a BlindfoldError-like error carrying this code. */
async function expectCode(promise, code, what) {
  let result;
  try {
    result = await promise;
  } catch (err) {
    expect(err?.code === code, `${what}: expected the error code "${code}", got ${describe(err)}`);
    return;
  }
  void result;
  throw new Failed(`${what}: expected the error code "${code}", but the call succeeded`);
}

function describe(err) {
  const code = err?.code ? `code "${err.code}"` : 'no code';
  return `${code} (${clean(err?.message ?? String(err))})`;
}

// A detail is printed to a terminal and may end up in a pull request.
function clean(text) {
  return String(text).split(SECRET).join('<value>').split(SECOND_SECRET).join('<value>').slice(0, 300);
}

/** Every regular file at the path: the file itself, or a folder's content, plus siblings named after it. */
function storedFiles(file) {
  const found = [];
  const walk = (p) => {
    const stat = fs.statSync(p, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isDirectory()) for (const name of fs.readdirSync(p)) walk(path.join(p, name));
    else if (stat.isFile()) found.push(p);
  };
  walk(file);
  const dir = path.dirname(file);
  if (fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir)) {
      if (name !== path.basename(file) && name.startsWith(path.basename(file))) walk(path.join(dir, name));
    }
  }
  return found;
}

export async function checkVaultAdapter(adapter, { makeFile, options = {} } = {}) {
  const remote = adapter?.storage === 'remote';
  const create = (file, password = PASSWORD) => adapter.create(file, password, options);
  const open = (file, password = PASSWORD) => adapter.open(file, password, options);
  const results = [];

  async function check(name, body, { localFileOnly = false } = {}) {
    if (localFileOnly && remote) {
      results.push({ name, ok: true, skipped: true, detail: "skipped: the adapter declares storage = 'remote', so there is no local file to inspect" });
      return;
    }
    try {
      await body();
      results.push({ name, ok: true, detail: '' });
    } catch (err) {
      results.push({ name, ok: false, detail: err instanceof Failed ? clean(err.message) : `unexpected error: ${describe(err)}` });
    }
  }

  if (typeof adapter?.create !== 'function' || typeof adapter?.open !== 'function' || typeof makeFile !== 'function') {
    return [{ name: 'the module exports the functions create and open', ok: false,
      detail: typeof makeFile !== 'function' ? 'checkVaultAdapter needs a makeFile function' : 'create and open must both be exported functions' }];
  }

  await check('round trip of an entry, including one with value null', async () => {
    const vault = await create(makeFile());
    for (const name of ['get', 'set', 'list', 'delete']) {
      expect(typeof vault?.[name] === 'function', `create must return an object with the method ${name}`);
    }
    expect(same(await vault.list(), []), 'a new vault must list no entries');
    expect((await vault.get(REF)) === null, 'get of an unknown reference must return null');
    await vault.set(REF, entry());
    expect(same(await vault.get(REF), entry()), 'get must return exactly the entry that was set');
    const revoked = { ...entry(), value: null, revokedAt: '2026-12-02T12:00:00.000Z' };
    await vault.set(REF, revoked);
    const read = await vault.get(REF);
    expect(read?.value === null, 'an entry stored with value null must come back with value null, not an empty string');
    expect(same(read, revoked), 'set on an existing reference must replace the entry');
  });

  await check('list returns the references sorted', async () => {
    const vault = await create(makeFile());
    await vault.set(REF, entry());
    await vault.set(OTHER_REF, otherEntry());
    expect(same(await vault.list(), [OTHER_REF, REF]), 'list must return every reference, sorted');
  });

  await check('delete returns true, then false', async () => {
    const vault = await create(makeFile());
    await vault.set(REF, entry());
    expect((await vault.delete(REF)) === true, 'delete of an existing entry must return true');
    expect((await vault.delete(REF)) === false, 'delete of a missing entry must return false');
    expect((await vault.get(REF)) === null, 'a deleted entry must be gone');
    expect(same(await vault.list(), []), 'a deleted entry must not be listed');
  });

  await check("a second handle on the same vault sees the first one's writes", async () => {
    const file = makeFile();
    const first = await create(file);
    await first.set(REF, entry());
    const second = await open(file);
    expect(same(await second.get(REF), entry()), 'a handle opened later must read what the first one wrote');
    await second.set(OTHER_REF, otherEntry());
    expect(same(await first.list(), [OTHER_REF, REF]), 'the first handle must see a write made through the second');
    expect((await second.delete(REF)) === true, 'the second handle must be able to delete');
    expect((await first.get(REF)) === null, 'the first handle must see a delete made through the second');
  });

  await check('the secret value is not in the stored bytes in clear text, base64 or hex', async () => {
    const file = makeFile();
    await (await create(file)).set(REF, entry());
    const files = storedFiles(file);
    expect(files.length > 0, `the adapter wrote nothing at ${file}; if its secrets are not in a local file, it must export storage = 'remote'`);
    const forms = { 'clear text': SECRET, base64: Buffer.from(SECRET).toString('base64'), hex: Buffer.from(SECRET).toString('hex') };
    for (const stored of files) {
      const bytes = fs.readFileSync(stored).toString('latin1');
      for (const [form, text] of Object.entries(forms)) {
        expect(!bytes.includes(text), `the value is readable in ${form} in ${path.basename(stored)}`);
      }
    }
  }, { localFileOnly: true });

  await check('a weak master password is refused with weak_master_password', async () => {
    const file = makeFile();
    await expectCode(create(file, WEAK_PASSWORD), 'weak_master_password', 'create with a 5-character password');
    if (!remote) expect(!fs.existsSync(file), 'a refused create must not leave a vault file behind');
  });

  await check('a wrong master password is refused with wrong_master_password', async () => {
    const file = makeFile();
    await (await create(file)).set(REF, entry());
    const before = fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file) : null;
    await expectCode(open(file, WRONG_PASSWORD), 'wrong_master_password', 'open with a wrong password');
    if (before) expect(before.equals(fs.readFileSync(file)), 'a refused open must leave the file unchanged');
    expect(same(await (await open(file)).get(REF), entry()), 'the right password must still open the vault afterwards');
  });

  await check('opening a missing vault gives no_vault', async () => {
    const file = makeFile();
    await expectCode(open(file), 'no_vault', 'open of a vault that was never created');
    if (!remote) expect(!fs.existsSync(file), 'open must not create a vault');
  });

  await check('create refuses to replace an existing vault with vault_exists', async () => {
    const file = makeFile();
    const vault = await create(file);
    await vault.set(REF, entry());
    await expectCode(create(file), 'vault_exists', 'create over an existing vault');
    await expectCode(create(file, 'another good password'), 'vault_exists', 'create over an existing vault with another password');
    expect(same(await (await open(file)).get(REF), entry()), 'the existing vault must keep its entries');
  });

  await check('a damaged file gives vault_corrupt and its bytes are unchanged', async () => {
    const file = makeFile();
    const vault = await create(file);
    await vault.set(REF, entry());
    expect(fs.existsSync(file) && fs.statSync(file).isFile(),
      `there is no file at ${file} to damage; if the adapter keeps no local file, it must export storage = 'remote'`);
    fs.writeFileSync(file, GARBAGE);
    await expectCode(vault.set(OTHER_REF, otherEntry()), 'vault_corrupt', 'set on a damaged file');
    await expectCode(vault.delete(REF), 'vault_corrupt', 'delete on a damaged file');
    await expectCode(open(file), 'vault_corrupt', 'open of a damaged file');
    await expectCode(create(file), 'vault_exists', 'create over a damaged file');
    expect(GARBAGE.equals(fs.readFileSync(file)), 'the damaged file was overwritten; a vault that cannot be opened must be left untouched');
  }, { localFileOnly: true });

  return results;
}
