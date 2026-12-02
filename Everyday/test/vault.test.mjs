import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileVault } from '../src/vault/file-vault.mjs';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-test-')), 'vault.json');

test('a value survives a round trip and is not stored in clear text', async () => {
  const file = tmp();
  const key = FileVault.create(file, 'correct horse battery');
  const vault = new FileVault(file, key);
  await vault.set('vault://svc/token', { value: 'tok_1234567890abcdef', kind: 'api_token' });
  assert.equal((await new FileVault(file, key).get('vault://svc/token')).value, 'tok_1234567890abcdef');
  assert.deepEqual(await vault.list(), ['vault://svc/token']);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('tok_1234567890abcdef'));
  assert.equal(await vault.delete('vault://svc/token'), true);
  assert.equal(await vault.get('vault://svc/token'), null);
});

test('unlock derives the same key and rejects a wrong master password', () => {
  const file = tmp();
  const key = FileVault.create(file, 'correct horse battery');
  assert.ok(FileVault.unlock(file, 'correct horse battery').equals(key));
  assert.throws(() => FileVault.unlock(file, 'wrong password!'), { code: 'wrong_master_password' });
  assert.throws(() => FileVault.create(tmp(), 'short'), { code: 'weak_master_password' });
});

test('an existing vault is never replaced, a damaged one is never overwritten', async () => {
  const file = tmp();
  const key = FileVault.create(file, 'correct horse battery');
  assert.throws(() => FileVault.create(file, 'another password'), { code: 'vault_exists' });

  fs.writeFileSync(file, '{ this is not json');
  const vault = new FileVault(file, key);
  await assert.rejects(vault.set('vault://svc/token', { value: 'x' }), { code: 'vault_corrupt' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{ this is not json');
});

test('a wrong session key cannot read or overwrite the vault', async () => {
  const file = tmp();
  const key = FileVault.create(file, 'correct horse battery');
  await new FileVault(file, key).set('vault://svc/token', { value: 'tok_1234567890abcdef' });
  const before = fs.readFileSync(file, 'utf8');
  const stranger = new FileVault(file, Buffer.alloc(32, 7));
  await assert.rejects(stranger.get('vault://svc/token'), { code: 'vault_locked' });
  await assert.rejects(stranger.set('vault://svc/other', { value: 'y' }), { code: 'vault_locked' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});
