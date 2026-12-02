// The same contract for every vault adapter: what the broker relies on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createVault, openVault, vaultTypes } from '../src/vault/index.mjs';

const PASSWORD = 'correct horse battery';
const SECRET = 'tok_live_1234567890abcdef';

for (const type of vaultTypes) {
  const spec = () => ({ type, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), `blindfold-${type}-`)), `vault.${type}`) });
  const entry = { ref: 'vault://svc/token', service: 'svc', kind: 'api_token', value: SECRET, scopes: ['a', 'b'], revokedAt: null };

  test(`${type}: stores, lists, updates and deletes entries; another handle sees the writes`, async () => {
    const s = spec();
    const vault = await createVault(s, PASSWORD);
    assert.deepEqual(await vault.list(), []);
    assert.equal(await vault.get('vault://svc/token'), null);
    await vault.set('vault://svc/token', entry);
    await vault.set('vault://svc/another', { ...entry, ref: 'vault://svc/another', value: 'second-value-000000' });
    const other = await openVault(s, PASSWORD);
    assert.deepEqual(await other.get('vault://svc/token'), entry);
    assert.deepEqual(await other.list(), ['vault://svc/another', 'vault://svc/token']);
    const revoked = { ...entry, value: null, revokedAt: '2026-12-02T12:00:00.000Z' };
    await other.set('vault://svc/token', revoked);
    assert.deepEqual(await vault.get('vault://svc/token'), revoked);
    assert.equal(await vault.delete('vault://svc/another'), true);
    assert.equal(await vault.delete('vault://svc/another'), false);
    assert.deepEqual(await other.list(), ['vault://svc/token']);
  });

  test(`${type}: the value is not in the file in clear text, base64 or hex`, async () => {
    const s = spec();
    await (await createVault(s, PASSWORD)).set('vault://svc/token', entry);
    const bytes = fs.readFileSync(s.file).toString('latin1');
    for (const form of [SECRET, Buffer.from(SECRET).toString('base64'), Buffer.from(SECRET).toString('hex')]) {
      assert.ok(!bytes.includes(form));
    }
  });

  test(`${type}: wrong, weak and missing passwords and files are refused with a code`, async () => {
    const s = spec();
    await assert.rejects(createVault(spec(), 'short'), { code: 'weak_master_password' });
    await assert.rejects(openVault(s, PASSWORD), { code: 'no_vault' });
    await createVault(s, PASSWORD);
    await assert.rejects(openVault(s, 'wrong password!'), { code: 'wrong_master_password' });
    await assert.rejects(createVault(s, PASSWORD), { code: 'vault_exists' });
  });

  test(`${type}: a damaged file is reported and never overwritten`, async () => {
    const s = spec();
    const vault = await createVault(s, PASSWORD);
    await vault.set('vault://svc/token', entry);
    fs.writeFileSync(s.file, 'this is not a vault');
    await assert.rejects(vault.set('vault://svc/other', entry), { code: 'vault_corrupt' });
    await assert.rejects(openVault(s, PASSWORD), { code: 'vault_corrupt' });
    assert.equal(fs.readFileSync(s.file, 'utf8'), 'this is not a vault');
  });
}

test('an unknown vault type is refused', async () => {
  await assert.rejects(openVault({ type: 'nope', file: 'x' }, PASSWORD), { code: 'unknown_vault_type' });
});
