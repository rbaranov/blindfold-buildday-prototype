// A third-party vault adapter is added by configuration: a module pinned by
// SHA-256. These tests cover the loader, the configuration path and the
// contract checker that every adapter must pass.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fileHash } from '../src/broker/recipes.mjs';
import { vaultSpec } from '../src/home.mjs';
import { checkVaultAdapter } from '../src/vault/contract.mjs';
import { createVault, openVault } from '../src/vault/index.mjs';

const PASSWORD = 'correct horse battery';
const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, '..', 'test-fixtures', name);
const cli = path.join(here, '..', 'src', 'cli', 'check-vault.mjs');
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-plugin-'));
const makeFile = () => path.join(tempDir(), 'vault');
const runCli = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

/** The spec the broker would build from the owner's configuration. */
function specFor(module, extra = {}) {
  const home = tempDir();
  const config = { vault: { type: 'module', module, sha256: fileHash(module), file: 'plugin.vault', ...extra } };
  return { home, spec: vaultSpec(home, config) };
}

test('a pinned adapter module is loaded from the configuration and works as a vault', async () => {
  const { home, spec } = specFor(fixture('good-vault.mjs'), { options: { url: 'http://127.0.0.1:1', space: 'team' } });
  assert.equal(spec.file, path.join(home, 'plugin.vault'));
  const vault = await createVault(spec, PASSWORD);
  const entry = { ref: 'vault://svc/token', service: 'svc', kind: 'api_token', value: 'tok_live_plugin_000000', scopes: [], revokedAt: null };
  await vault.set(entry.ref, entry);
  const again = await openVault(spec, PASSWORD);
  assert.deepEqual(await again.get(entry.ref), entry);
  assert.deepEqual(await again.list(), [entry.ref]);
  // The options from the configuration reach the adapter as the third argument.
  const { seenOptions } = await import('../test-fixtures/good-vault.mjs');
  assert.deepEqual(spec.options, { url: 'http://127.0.0.1:1', space: 'team' });
  assert.deepEqual(seenOptions.slice(-2), [spec.options, spec.options]);
});

test('vaultSpec keeps the built-in forms and passes a module vault through', () => {
  const home = tempDir();
  assert.deepEqual(vaultSpec(home, {}), { type: 'file', file: path.join(home, 'vault.json') });
  assert.deepEqual(vaultSpec(home, { vault: { type: 'kdbx', file: 'vault.kdbx' } }), { type: 'kdbx', file: path.join(home, 'vault.kdbx') });
  const absolute = path.join(tempDir(), 'elsewhere.vault');
  assert.deepEqual(vaultSpec(home, { vault: { type: 'module', module: '/m.mjs', sha256: 'abc', file: absolute } }),
    { type: 'module', module: '/m.mjs', sha256: 'abc', file: absolute, options: {} });
  // "file" is optional for an adapter whose secrets are remote.
  assert.equal(vaultSpec(home, { vault: { type: 'module', module: '/m.mjs', sha256: 'abc' } }).file, undefined);
});

test('a changed, unpinned, missing or invalid adapter module is refused', async () => {
  const good = specFor(fixture('good-vault.mjs')).spec;
  await assert.rejects(openVault({ ...good, sha256: '0'.repeat(64) }, PASSWORD), { code: 'vault_module_changed' });
  await assert.rejects(createVault({ ...good, sha256: '0'.repeat(64) }, PASSWORD), { code: 'vault_module_changed' });
  await assert.rejects(openVault({ ...good, sha256: undefined }, PASSWORD), { code: 'vault_module_changed' });
  await assert.rejects(openVault({ ...good, module: fixture('not-there.mjs') }, PASSWORD), { code: 'vault_module_missing' });
  await assert.rejects(openVault({ ...good, module: undefined }, PASSWORD), { code: 'vault_module_missing' });
  await assert.rejects(openVault({ ...good, module: 'relative/adapter.mjs' }, PASSWORD), { code: 'vault_module_missing' });
  await assert.rejects(openVault(specFor(fixture('no-functions-vault.mjs')).spec, PASSWORD), { code: 'vault_module_invalid' });
  // A refused module must not have created anything.
  assert.equal(fs.existsSync(good.file), false);
});

test('a module that changes after the owner pinned it is refused', async () => {
  const dir = tempDir();
  const module = path.join(dir, 'adapter.mjs');
  const source = `export { create, open } from ${JSON.stringify(new URL('../src/vault/file-vault.mjs', import.meta.url).href)};\n`;
  fs.writeFileSync(module, source);
  const spec = { type: 'module', module, sha256: fileHash(module), file: path.join(dir, 'vault'), options: {} };
  await createVault(spec, PASSWORD);
  fs.writeFileSync(module, `${source}// one more line, added later\n`);
  await assert.rejects(openVault(spec, PASSWORD), { code: 'vault_module_changed' });
});

test('the contract passes for a good adapter and skips the file checks for a remote one', async () => {
  const good = await checkVaultAdapter(await import('../test-fixtures/good-vault.mjs'), { makeFile });
  assert.deepEqual(good.filter((r) => !r.ok || r.skipped), []);
  const remote = await checkVaultAdapter(await import('../test-fixtures/remote-vault.mjs'), { makeFile });
  assert.deepEqual(remote.filter((r) => !r.ok), []);
  assert.equal(remote.filter((r) => r.skipped).length, 2);
});

test('the contract catches an adapter that stores values in clear text', async () => {
  const results = await checkVaultAdapter(await import('../test-fixtures/cleartext-vault.mjs'), { makeFile });
  const failed = results.filter((r) => !r.ok);
  assert.equal(failed.length, 1, JSON.stringify(failed));
  assert.match(failed[0].name, /clear text/);
  assert.match(failed[0].detail, /readable in clear text/);
  // A detail never repeats the value itself.
  assert.ok(!JSON.stringify(results).includes('tok_live_1234567890abcdef'));
});

test('the contract reports a module without create and open instead of throwing', async () => {
  const results = await checkVaultAdapter(await import('../test-fixtures/no-functions-vault.mjs'), { makeFile });
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
});

test('check-vault: exit code 0 with the configuration for a good adapter, 1 for a bad one, 2 for wrong usage', () => {
  const good = runCli(fixture('good-vault.mjs'), '{"space":"team"}');
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /10 checks: 10 ok, 0 failed, 0 skipped/);
  const printed = JSON.parse(good.stdout.slice(good.stdout.lastIndexOf('\n{')));
  assert.deepEqual(printed, {
    type: 'module',
    module: fixture('good-vault.mjs'),
    sha256: fileHash(fixture('good-vault.mjs')),
    file: 'good-vault.vault',
    options: { space: 'team' },
  });

  const bad = runCli(fixture('cleartext-vault.mjs'));
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /FAIL {5}the secret value is not in the stored bytes/);
  assert.ok(!bad.stdout.includes('"type": "module"'), 'a failing adapter gets no configuration to paste');

  assert.equal(runCli(fixture('no-functions-vault.mjs')).status, 1);
  const none = runCli();
  assert.equal(none.status, 2);
  assert.match(none.stderr, /Usage:/);
  assert.equal(runCli(fixture('not-there.mjs')).status, 2);
  assert.equal(runCli(fixture('good-vault.mjs'), 'not json').status, 2);
});
