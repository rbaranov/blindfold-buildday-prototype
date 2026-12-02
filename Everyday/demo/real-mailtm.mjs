#!/usr/bin/env node
// `npm run demo:real:mailtm`: the chain against a second real service, mail.tm.
// (`npm run demo:real` uses ntfy.sh; this one came first and is kept because it works the same way.)
//
// `npm run demo` uses local services, so that it needs no network and no
// account. This script answers the question that leaves open: does it work
// against a service nobody in this repository controls? It uses mail.tm, a
// disposable-mailbox service with a public API. It needs internet access and
// it creates one throwaway mailbox at mail.tm, which it deletes at the end.
//
// What it proves, through a real MCP client: the agent asks Blindfold to
// register, Blindfold creates the mailbox and keeps the generated password in
// the vault, mints a bearer token, starts an application with a local
// stand-in, the application reads its mailbox through the gateway, `revoke`
// deletes the mailbox at the provider, and no value is readable anywhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileHash } from '../src/broker/recipes.mjs';
import { paths, writeFileAtomic } from '../src/home.mjs';
import { scan } from '../src/leakscan.mjs';
import {
  checkNode, connectIdentity, createHome, freePort, projectDir, randomPassword, readTree, revealAll,
  startBrokerProcess, startServices,
} from './lib.mjs';

checkNode();

class DemoFailure extends Error {}
const check = (ok, what) => { if (!ok) throw new DemoFailure(what); };
const compact = (value) => JSON.stringify(value).replace(/"([a-z_]+)":/g, '$1:');
const printed = [];
const say = (line) => { printed.push(line); console.log(line); };
const API = 'https://api.mail.tm';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-real-'));
const cleanup = [];
let exitCode = 0;

async function direct(pathname, token) {
  const res = await fetch(API + pathname, { headers: { accept: 'application/json', authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(40000) });
  return res.status;
}

try {
  say(`Blindfold against a real service. Node ${process.version}. Needs internet access.`);
  say('Service: mail.tm, a disposable mailbox with a public API. Nobody in this repository controls it.');
  say('One throwaway mailbox is created there and deleted at the end.');

  try {
    const probe = await fetch(`${API}/domains`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(40000) });
    if (!probe.ok) throw new Error(`mail.tm answered HTTP ${probe.status}: the service itself is unavailable right now`);
  } catch (err) {
    console.log(`\nNot run: ${/^mail\.tm answered/.test(err.message) ? err.message : `mail.tm cannot be reached from this machine (${err.message})`}.`);
    console.log('This run needs internet access and a service outside this repository; try again in a few minutes.');
    console.log('A recorded run is in docs/real-service-run.md. `npm run demo` shows the same chain on local services.');
    exitCode = 2;
    throw new DemoFailure('skip');
  }

  // ---------------------------------------------------------------- 1
  say('\n[1/5] One-time owner setup');
  const masterPassword = randomPassword();
  const config = await createHome({ home, masterPassword });
  const p = paths(home);
  // One more service is one recipe file plus configuration, as for the local ones.
  const recipeFile = path.join(projectDir, 'demo', 'recipes', 'mailtm.mjs');
  config.recipes.mailtm = { module: recipeFile, sha256: fileHash(recipeFile) };
  config.policy.register.push('mailtm');
  config.services.mailtm = { baseUrl: API };
  config.ports.mailcheck = await freePort();
  config.targets.mailcheck = {
    type: 'process', mode: 'proxy', command: 'node', args: ['server.mjs'],
    cwd: path.join(projectDir, 'demo', 'services', 'mailcheck'),
    port: config.ports.mailcheck, health: '/health',
    acceptsEnv: ['MAILTM_TOKEN'], serviceUrlEnv: { mailtm: 'MAILTM_URL' },
  };
  writeFileAtomic(p.config, JSON.stringify(config, null, 2));
  const services = await startServices(home);
  cleanup.push(services.stop);
  await connectIdentity(home, masterPassword);
  const brokerProcess = await startBrokerProcess(home, masterPassword);
  cleanup.push(brokerProcess.stop);
  say('      vault created; broker started with the key in its memory only');
  say('      policy: the agent may register with "mailtm"; recipe demo/recipes/mailtm.mjs pinned by SHA-256');

  // ---------------------------------------------------------------- 2
  say('\n[2/5] The agent works through MCP (this is everything a model would see)');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(projectDir, 'src', 'mcp', 'server.mjs')],
    env: { ...process.env, BLINDFOLD_HOME: home },
    stderr: 'inherit',
  });
  const client = new Client({ name: 'blindfold-real-demo', version: '0.1.0' });
  await client.connect(transport);
  cleanup.push(() => client.close());
  const transcript = [];

  async function call(name, args, { expectError = false } = {}) {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.map((c) => c.text).join('\n');
    transcript.push(JSON.stringify({ name, args }), text);
    let json;
    try { json = JSON.parse(text); } catch { json = { text }; }
    say(`      -> ${name} ${compact(args)}`);
    say(`      <- ${compact(json)}`);
    check(Boolean(result.isError) === expectError, `tool ${name}: ${json.message || text}`);
    return json;
  }

  const account = await call('register', { service: 'mailtm' });
  check(account.status === 'registered' && /@/.test(account.account || ''), 'the mailbox was not registered');
  // From here on a mailbox exists at mail.tm: delete it even if a later step fails.
  let mailboxDeleted = false;
  cleanup.push(async () => {
    if (!mailboxDeleted) await client.callTool({ name: 'revoke', arguments: { ref: 'vault://mailtm/api-token' } });
  });
  const token = await call('provision', { service: 'mailtm', kind: 'api_token', scopes: ['mailbox:read'] });
  check(token.ref === 'vault://mailtm/api-token', 'no reference came back for the token');
  await call('provision', { service: 'mailtm', kind: 'api_token', scopes: ['mailbox:write'], name: 'wide-token' }, { expectError: true });
  const delivered = await call('deliver', { target: 'mailcheck', env: { MAILTM_TOKEN: token.ref } });
  check(delivered.mode === 'proxy', 'the application was not started in proxy mode');

  // ---------------------------------------------------------------- 3
  say('\n[3/5] The application uses the secret without holding it');
  const appUrl = `http://127.0.0.1:${config.ports.mailcheck}`;
  const inbox = await fetch(`${appUrl}/inbox`);
  const inboxBody = await inbox.json();
  say(`      GET ${appUrl}/inbox -> ${inbox.status} ${compact(inboxBody)}`);
  check(inbox.status === 200 && inboxBody.address === account.account, 'the application could not read its mailbox at mail.tm through the gateway');
  const appEnv = fs.readFileSync(path.join(p.run, 'mailcheck.env.json'), 'utf8');
  check(/bf_local_/.test(appEnv), 'the application environment holds no stand-in');
  say('      the application reached mail.tm with a local stand-in; the gateway put the real token in on the way out');

  // ---------------------------------------------------------------- 4
  say('\n[4/5] Revocation is real at the provider');
  const secrets = await revealAll(home, masterPassword); // owner side, before revocation clears the value
  const real = secrets.find((s) => s.ref === token.ref);
  const beforeRevoke = await direct('/me', real.value);
  await call('revoke', { ref: token.ref });
  mailboxDeleted = true;
  const afterRevoke = await direct('/me', real.value);
  say(`      owner-side check at mail.tm with the real token: HTTP ${beforeRevoke} before revoke, HTTP ${afterRevoke} after (the mailbox is deleted)`);
  check(beforeRevoke === 200 && afterRevoke !== 200, 'revocation did not take effect at mail.tm');
  const inboxAfter = await fetch(`${appUrl}/inbox`);
  say(`      GET ${appUrl}/inbox after revocation -> ${inboxAfter.status}`);
  check(inboxAfter.status === 401, 'the application still reads the mailbox after revocation');

  // ---------------------------------------------------------------- 5
  say('\n[5/5] Leak scan: every secret value against everything a model could read');
  const surfaces = {
    'tool results and errors': transcript.join('\n'),
    'audit log': fs.readFileSync(p.audit, 'utf8'),
    'application log': fs.readFileSync(path.join(p.logs, 'mailcheck.log'), 'utf8'),
    'demo output': printed.join('\n'),
    'application environment': appEnv,
    'Blindfold home on disk': readTree(home, { skip: [] }).text,
  };
  // The identity session, the mailbox password and the bearer token.
  check(secrets.length === 3, `expected 3 secret values in the vault, found ${secrets.length}`);
  const findings = scan(surfaces, secrets);
  say(`      ${secrets.length} values x ${Object.keys(surfaces).length} surfaces (${Object.keys(surfaces).join(', ')}),`);
  say(`      raw, base64, hex and URL-encoded: ${findings.length} found`);
  for (const f of findings) say(`      LEAK: ${f.ref} (${f.form}) in ${f.surface}`);
  const planted = { ...surfaces, 'tool results and errors': `${surfaces['tool results and errors']}\n{"debug":"${Buffer.from(real.value).toString('base64')}"}` };
  const control = scan(planted, secrets);
  say(`      control: a planted base64 leak -> ${control.length > findings.length ? 'caught' : 'MISSED'}`);
  check(control.length > findings.length, 'the leak scan missed a planted leak, so its "0 found" proves nothing');
  check(findings.length === 0, 'a secret value is readable by the model');

  say('');
  say('PASS on a real service. A mailbox was created at mail.tm, read by an application through the gateway, and deleted.');
  say('      Places where a model can read a secret value: 0. The mailbox password never left the vault.');
} catch (err) {
  if (err.message !== 'skip') {
    exitCode = 1;
    console.log('');
    console.log(err instanceof DemoFailure ? `FAIL: ${err.message}` : `FAIL: ${err.message}\n${err.stack}`);
  }
} finally {
  for (const fn of cleanup.reverse()) { try { await fn(); } catch { /* already gone */ } }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  fs.rmSync(`${home}-demo-providers`, { recursive: true, force: true, maxRetries: 3 });
  process.exit(exitCode);
}
