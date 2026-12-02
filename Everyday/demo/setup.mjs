#!/usr/bin/env node
// The owner's one-time setup: create the vault under a master password,
// connect an identity, write the configuration. Run it in your own terminal,
// not through the agent. Nothing that can open the vault is written to disk.
//
//   npm run setup                    Blindfold's own encrypted file as the vault
//   npm run setup -- --vault kdbx    a KeePass (KDBX) file as the vault
//   npm run setup -- --vault-module path/to/adapter.mjs    your own vault adapter (see docs/adding-a-vault.md)
import fs from 'node:fs';
import path from 'node:path';
import { BlindfoldError } from '../src/errors.mjs';
import { homeDir, paths } from '../src/home.mjs';
import { readMasterPassword } from '../src/password.mjs';
import { vaultTypes } from '../src/vault/index.mjs';
import { checkNode, connectIdentity, createHome, randomPassword, startServices } from './lib.mjs';

checkNode();
const home = homeDir();
const p = paths(home);
const args = process.argv.slice(2);

async function main() {
  const vaultFlag = args.indexOf('--vault');
  const vaultType = vaultFlag >= 0 ? args[vaultFlag + 1] : 'file';
  const moduleFlag = args.indexOf('--vault-module');
  const vaultModule = moduleFlag >= 0 ? args[moduleFlag + 1] : null;
  if (moduleFlag >= 0 && (!vaultModule || !fs.existsSync(vaultModule))) {
    throw new BlindfoldError('vault_module_missing', `No adapter module at "${vaultModule ?? ''}".`,
      'Pass the path of the adapter: npm run setup -- --vault-module path/to/adapter.mjs. Check it first with npm run check-vault.');
  }
  if (!vaultTypes.includes(vaultType)) {
    throw new BlindfoldError('unknown_vault_type', `Unknown vault type "${vaultType}".`, `Use one of: ${vaultTypes.join(', ')}.`);
  }
  if (fs.existsSync(p.config)) {
    console.log(`Blindfold is already set up in ${home}. Nothing was changed.`);
    console.log('Next: `npm run services` in a second terminal, then open Claude Code in this folder.');
    return;
  }

  let password = await readMasterPassword('Choose a master password, 8 characters or more (hidden; Enter generates one): ', { allowEmpty: process.stdin.isTTY });
  let generated = false;
  if (!password) {
    password = randomPassword();
    generated = true;
  }
  const config = await createHome({ home, masterPassword: password, vaultType, vaultModule });
  const services = await startServices(home);
  try {
    await connectIdentity(home, password);
  } finally {
    await services.stop();
  }

  console.log(`\nBlindfold is set up in ${home}`);
  if (generated) {
    console.log(`Master password (shown once, write it down; it is stored nowhere): ${password}`);
  }
  const vaultLabel = { kdbx: 'KeePass file', file: 'Blindfold encrypted file', module: `plug-in adapter ${path.basename(config.vault.module || '')}, pinned by SHA-256,` }[config.vault.type];
  console.log(`  vault:     ${vaultLabel} ${config.vault.file}; the key is never written to disk`);
  console.log(`  identity:  ${config.owner.email} at AcmeID, session stored in the vault`);
  console.log(`  policy:    the agent may register with: ${config.policy.register.join(', ')}`);
  console.log(`  targets:   ${Object.keys(config.targets).join(', ')} (started by Blindfold, given local stand-ins instead of real secrets)`);
  console.log('\nNext:');
  console.log('  1. npm run services      (second terminal; it asks for the master password and keeps the vault unlocked in memory)');
  console.log('  2. open Claude Code in this folder and ask:');
  console.log('     "Connect AcmePay payments and AcmeMail receipts to the shop. Prove that a test order gets paid and that its receipt is delivered."');
}

main().catch((err) => {
  console.error(err instanceof BlindfoldError ? `${err.message}${err.hint ? `\n${err.hint}` : ''}` : err.message);
  process.exit(1);
});
