#!/usr/bin/env node
// Check a vault adapter module against the contract the broker relies on.
//
//   npm run check-vault -- path/to/adapter.mjs
//   npm run check-vault -- path/to/adapter.mjs '{"url":"http://127.0.0.1:8200"}'
//
// The optional second argument is a JSON object passed to the adapter as its
// `options`. The checks run in a temporary folder with made-up values; no real
// vault is touched. Prints one line per check, then the module's SHA-256 and
// the JSON to put under "vault" in the Blindfold configuration.
// Exit code: 0 when nothing failed, 1 when a check failed, 2 on wrong usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileHash } from '../broker/recipes.mjs';
import { checkVaultAdapter } from '../vault/contract.mjs';

function usage(problem) {
  if (problem) console.error(problem);
  console.error('Usage: npm run check-vault -- <path to adapter.mjs> [options as a JSON object]');
  process.exit(2);
}

const [modulePath, optionsJson, ...rest] = process.argv.slice(2);
if (!modulePath || rest.length) usage();
const file = path.resolve(modulePath);
if (!fs.existsSync(file) || !fs.statSync(file).isFile()) usage(`Not a file: ${file}`);

let options = {};
if (optionsJson !== undefined) {
  try {
    options = JSON.parse(optionsJson);
  } catch {
    usage('The options argument is not valid JSON.');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) usage('The options argument must be a JSON object.');
}

// Hash first: the configuration must pin the bytes that were checked.
const sha256 = fileHash(file);
let adapter;
try {
  adapter = await import(pathToFileURL(file).href);
} catch (err) {
  console.error(`The module ${file} could not be loaded: ${err?.message}`);
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-check-vault-'));
let count = 0;
const makeFile = () => {
  const dir = path.join(tmp, String(++count));
  fs.mkdirSync(dir);
  return path.join(dir, 'vault');
};

let results;
try {
  results = await checkVaultAdapter(adapter, { makeFile, options });
} finally {
  // Only the folder this run created, with made-up values in it.
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`Vault adapter: ${file}`);
for (const r of results) {
  if (r.skipped) console.log(`  skipped  ${r.name} (${r.detail.replace(/^skipped: /, '')})`);
  else if (r.ok) console.log(`  ok       ${r.name}`);
  else console.log(`  FAIL     ${r.name}: ${r.detail}`);
}
const failed = results.filter((r) => !r.ok).length;
const skipped = results.filter((r) => r.skipped).length;
console.log(`${results.length} checks: ${results.length - failed - skipped} ok, ${failed} failed, ${skipped} skipped`);
console.log(`sha256: ${sha256}`);

if (failed) {
  console.log('The adapter does not keep the contract yet. Fix the failed checks before it goes into a configuration.');
  process.exit(1);
}
const vault = { type: 'module', module: file, sha256, file: `${path.basename(file, path.extname(file))}.vault`, options };
console.log('Put this under "vault" in the Blindfold configuration (config.json in the Blindfold home):');
console.log(JSON.stringify(vault, null, 2));
if (fileHash(file) !== sha256) {
  console.log('Warning: the module file changed while it was being checked. Run the command again.');
  process.exit(1);
}
