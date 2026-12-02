// The same contract for every built-in vault adapter: what the broker relies
// on. The checks themselves live in src/vault/contract.mjs, so that a
// third-party adapter is held to exactly the same list (`npm run check-vault`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkVaultAdapter } from '../src/vault/contract.mjs';
import { createVault, openVault, vaultTypes } from '../src/vault/index.mjs';

const PASSWORD = 'correct horse battery';
const EXPECTED_CHECKS = 10;

for (const type of vaultTypes) {
  test(`${type}: the adapter keeps the whole vault contract`, async () => {
    const makeFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), `blindfold-${type}-`)), `vault.${type}`);
    // Through createVault and openVault, so that choosing the adapter by type is covered too.
    const adapter = {
      create: (file, masterPassword) => createVault({ type, file }, masterPassword),
      open: (file, masterPassword) => openVault({ type, file }, masterPassword),
    };
    const results = await checkVaultAdapter(adapter, { makeFile });
    assert.equal(results.length, EXPECTED_CHECKS);
    for (const result of results) {
      assert.ok(result.ok, `${result.name}: ${result.detail}`);
      assert.ok(!result.skipped, `${result.name} must run for a file-based adapter`);
    }
  });
}

test('an unknown vault type is refused', async () => {
  await assert.rejects(openVault({ type: 'nope', file: 'x' }, PASSWORD), { code: 'unknown_vault_type' });
  await assert.rejects(createVault({ type: 'constructor', file: 'x' }, PASSWORD), { code: 'unknown_vault_type' });
});
