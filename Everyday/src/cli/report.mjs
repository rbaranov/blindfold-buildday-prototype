#!/usr/bin/env node
// Owner-side command: one page of what the agent did in the owner's name.
//
//   npm run report
//
// It reads the audit log in the Blindfold home. The log stores no secret, so
// the command needs no master password and no running broker.
import fs from 'node:fs';
import { homeDir, paths } from '../home.mjs';
import { checkNode } from '../owner.mjs';
import { buildReport, parseAudit } from '../report.mjs';

checkNode();
const file = paths(homeDir()).audit;
let text;
try {
  text = fs.readFileSync(file, 'utf8');
} catch (err) {
  if (err.code === 'ENOENT') {
    console.log(`No audit log at ${file}: nothing has been done in your name yet. Run \`npm run setup\` and \`npm run services\` first.`);
    process.exit(0);
  }
  console.error(`The audit log at ${file} could not be read (${err.code || 'error'}). Check the file's permissions.`);
  process.exit(1);
}
console.log(buildReport(parseAudit(text)).join('\n'));
