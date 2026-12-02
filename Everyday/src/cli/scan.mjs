#!/usr/bin/env node
// Owner-side check: search files (for example a saved agent transcript) for
// every secret value in the vault, in raw, base64, hex and URL-encoded form.
//
//   npm run scan -- path/to/transcript.jsonl [more files]
//
// It needs the master password (hidden prompt, or the first line of stdin).
// Prints counts only, never a value. Exit code 1 if anything is found.
import fs from 'node:fs';
import { BlindfoldError } from '../errors.mjs';
import { homeDir } from '../home.mjs';
import { scan } from '../leakscan.mjs';
import { checkNode, revealAll } from '../owner.mjs';
import { readMasterPassword } from '../password.mjs';

checkNode();
const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Usage: npm run scan -- <file> [more files]');
  process.exit(2);
}

// Check the arguments before asking for the password.
for (const file of files) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    console.error(`Not a file: ${file}\nUsage: npm run scan -- <file> [more files]`);
    process.exit(2);
  }
}

try {
  const secrets = await revealAll(homeDir(), await readMasterPassword('Master password (hidden): '));
  if (secrets.length === 0) {
    console.error('The vault holds no secret values, so there is nothing to search for.');
    process.exit(2);
  }
  const surfaces = {};
  for (const file of files) {
    surfaces[file] = fs.readFileSync(file, 'utf8');
  }
  const findings = scan(surfaces, secrets);
  const bytes = Object.values(surfaces).reduce((n, text) => n + Buffer.byteLength(text), 0);
  console.log(`Leak scan: ${secrets.length} vault values x ${files.length} file(s), ${bytes} bytes; raw, base64, hex and URL-encoded: ${findings.length} found`);
  for (const f of findings) console.log(`LEAK: ${f.ref} (${f.form}) in ${f.surface}`);
  process.exit(findings.length ? 1 : 0);
} catch (err) {
  console.error(err instanceof BlindfoldError ? `${err.message}${err.hint ? `\n${err.hint}` : ''}` : err.message);
  process.exit(2);
}
