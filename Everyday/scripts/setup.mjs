#!/usr/bin/env node
// The owner's one-time setup: create the vault under a master password,
// connect an identity, write the configuration. Run it in your own terminal,
// not through the agent.
//
//   npm run setup               create everything (asks for a master password)
//   npm run setup -- --unlock   derive the session key again after a lock
//   npm run setup -- --lock     remove the session key; the vault stays on disk
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { BlindfoldError } from '../src/errors.mjs';
import { homeDir, paths, writeFileAtomic } from '../src/home.mjs';
import { FileVault } from '../src/vault/file-vault.mjs';
import { checkNode, connectIdentity, createHome, randomPassword, startServices } from './lib.mjs';

checkNode();
const home = homeDir();
const p = paths(home);
const args = process.argv.slice(2);

async function askPassword(question) {
  if (process.env.BLINDFOLD_MASTER_PASSWORD) return process.env.BLINDFOLD_MASTER_PASSWORD;
  if (!process.stdin.isTTY) {
    throw new BlindfoldError('no_terminal', 'Setup needs a master password and there is no terminal to ask for it.',
      'Run `npm run setup` in your own terminal, or set BLINDFOLD_MASTER_PASSWORD for an unattended setup.');
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function main() {
  if (args.includes('--lock')) {
    if (fs.existsSync(p.sessionKey)) fs.rmSync(p.sessionKey);
    console.log(`Locked. The vault in ${home} cannot be used until \`npm run setup -- --unlock\`.`);
    return;
  }
  if (args.includes('--unlock')) {
    const key = FileVault.unlock(p.vault, await askPassword('Master password (input is visible): '));
    writeFileAtomic(p.sessionKey, key.toString('hex'));
    console.log('Unlocked.');
    return;
  }
  if (fs.existsSync(p.config) || fs.existsSync(p.vault)) {
    console.log(`Blindfold is already set up in ${home}. Nothing was changed.`);
    console.log('Next: `npm run services` in a second terminal, then open Claude Code in this folder.');
    return;
  }

  let password = await askPassword('Choose a master password, 8 characters or more (input is visible; Enter generates one): ');
  let generated = false;
  if (!password) {
    password = randomPassword();
    generated = true;
  }
  const config = await createHome({ home, masterPassword: password });
  const services = await startServices(home);
  try {
    await connectIdentity(home);
  } finally {
    await services.stop();
  }

  console.log(`\nBlindfold is set up in ${home}`);
  if (generated) {
    console.log(`Master password (shown once, write it down; you need it to unlock the vault again): ${password}`);
  }
  console.log(`  identity:  ${config.owner.email} at AcmeID, session stored in the vault`);
  console.log(`  policy:    the agent may register with: ${config.policy.register.join(', ')}`);
  console.log(`  targets:   ${Object.keys(config.targets).join(', ')} (the only commands that ever receive secret values)`);
  console.log(`  services:  AcmePay ${config.services.acmepay.baseUrl}, AcmeID ${config.identity.issuer}, shop http://127.0.0.1:${config.ports.shop}`);
  console.log('\nNext:');
  console.log('  1. npm run services      (second terminal, keep it open)');
  console.log('  2. open Claude Code in this folder and ask:');
  console.log('     "Connect AcmePay payments to the shop and prove a test payment goes through."');
}

main().catch((err) => {
  if (err instanceof BlindfoldError) {
    console.error(`${err.message}${err.hint ? `\n${err.hint}` : ''}`);
  } else {
    console.error(err.message);
  }
  process.exit(1);
});
