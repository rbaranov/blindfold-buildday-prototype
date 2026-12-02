#!/usr/bin/env node
// `npm run demo:real`: the same chain against a REAL third-party service.
//
// `npm run demo` uses local services, so that it needs no network and no
// account. This script answers the question that leaves open: does it work
// against a service nobody in this repository controls? It uses ntfy.sh, a
// notification service with accounts and access tokens. It needs internet
// access and it creates one throwaway account at ntfy.sh, which it deletes at
// the end.
//
// What it proves, through a real MCP client: the agent asks Blindfold to
// register, Blindfold creates the account and keeps the generated password in
// the vault, mints an access token, starts an application with a local
// stand-in, the application sends a notification through the gateway, the
// gateway removes the real token from the provider's answer, `revoke` ends
// that token at the provider, and no value is readable anywhere.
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
const API = 'https://ntfy.sh';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-real-'));
const cleanup = [];
let exitCode = 0;

async function direct(pathname, token) {
  const res = await fetch(API + pathname, { headers: { accept: 'application/json', authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(40000) });
  return res.status;
}

/** Owner side: delete the throwaway account at ntfy.sh with its user name and password. */
async function deleteAccount(username, password) {
  const res = await fetch(`${API}/v1/account`, {
    method: 'DELETE',
    headers: { authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
    signal: AbortSignal.timeout(40000),
  });
  return res.status;
}

try {
  say(`Blindfold against a real service. Node ${process.version}. Needs internet access.`);
  say('Service: ntfy.sh, a notification service with accounts and access tokens. Nobody in this repository controls it.');
  say('One throwaway account is created there and deleted at the end.');

  try {
    const probe = await fetch(`${API}/v1/health`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(40000) });
    if (!probe.ok) throw new Error(`ntfy.sh answered HTTP ${probe.status}: the service itself is unavailable right now`);
  } catch (err) {
    console.log(`\nNot run: ${/^ntfy\.sh answered/.test(err.message) ? err.message : `ntfy.sh cannot be reached from this machine (${err.message})`}.`);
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
  const recipeFile = path.join(projectDir, 'demo', 'recipes', 'ntfy.mjs');
  config.recipes.ntfy = { module: recipeFile, sha256: fileHash(recipeFile) };
  config.policy.register.push('ntfy');
  config.services.ntfy = { baseUrl: API };
  config.ports.notifier = await freePort();
  config.targets.notifier = {
    type: 'process', mode: 'proxy', command: 'node', args: ['server.mjs'],
    cwd: path.join(projectDir, 'demo', 'services', 'notifier'),
    port: config.ports.notifier, health: '/health',
    acceptsEnv: ['NTFY_TOKEN'], serviceUrlEnv: { ntfy: 'NTFY_URL' },
  };
  writeFileAtomic(p.config, JSON.stringify(config, null, 2));
  const services = await startServices(home);
  cleanup.push(services.stop);
  await connectIdentity(home, masterPassword);
  const brokerProcess = await startBrokerProcess(home, masterPassword);
  cleanup.push(brokerProcess.stop);
  say('      vault created; broker started with the key in its memory only');
  say('      policy: the agent may register with "ntfy"; recipe demo/recipes/ntfy.mjs pinned by SHA-256');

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

  const account = await call('register', { service: 'ntfy' });
  check(account.status === 'registered' && /^blindfold-/.test(account.account || ''), 'the account was not registered');
  // From here on an account exists at ntfy.sh: delete it even if a later step fails.
  let accountDeleted = false;
  const removeAccount = async () => {
    const password = (await revealAll(home, masterPassword)).find((s) => s.ref === 'vault://ntfy/account');
    const status = await deleteAccount(account.account, password.value);
    accountDeleted = status === 200;
    return status;
  };
  cleanup.push(async () => { if (!accountDeleted) await removeAccount(); });
  const token = await call('provision', { service: 'ntfy', kind: 'api_token', scopes: ['publish'] });
  check(token.ref === 'vault://ntfy/api-token', 'no reference came back for the token');
  await call('provision', { service: 'ntfy', kind: 'api_token', scopes: ['admin'], name: 'wide-token' }, { expectError: true });
  const delivered = await call('deliver', { target: 'notifier', env: { NTFY_TOKEN: token.ref } });
  check(delivered.mode === 'proxy', 'the application was not started in proxy mode');

  // ---------------------------------------------------------------- 3
  say('\n[3/5] The application uses the secret without holding it');
  const appUrl = `http://127.0.0.1:${config.ports.notifier}`;
  const sent = await fetch(`${appUrl}/notify`, { method: 'POST' });
  const sentBody = await sent.json();
  say(`      POST ${appUrl}/notify -> ${sent.status} ${compact(sentBody)}`);
  check(sent.status === 200 && sentBody.username === account.account && Boolean(sentBody.message_id),
    'the application could not publish through the gateway as the new account');
  const appEnv = fs.readFileSync(path.join(p.run, 'notifier.env.json'), 'utf8');
  check(/bf_local_/.test(appEnv), 'the application environment holds no stand-in');
  say('      ntfy.sh recognised the application as the new account: the gateway put the real token in on the way out');
  say('      ntfy.sh lists the token in its answer; the gateway replaced it before the application saw it (tokens_as_seen)');
  check(Array.isArray(sentBody.tokens_as_seen) && sentBody.tokens_as_seen.includes(`[${token.ref}]`), 'the gateway did not remove the real token from the provider answer');

  // ---------------------------------------------------------------- 4
  say('\n[4/5] Revocation is real at the provider');
  const secrets = await revealAll(home, masterPassword); // owner side, before revocation clears the value
  const real = secrets.find((s) => s.ref === token.ref);
  const beforeRevoke = await direct('/v1/account', real.value);
  await call('revoke', { ref: token.ref });
  const afterRevoke = await direct('/v1/account', real.value);
  say(`      owner-side check at ntfy.sh with the real token: HTTP ${beforeRevoke} before revoke, HTTP ${afterRevoke} after`);
  check(beforeRevoke === 200 && afterRevoke === 401, 'revocation did not take effect at ntfy.sh');
  const sentAfter = await fetch(`${appUrl}/notify`, { method: 'POST' });
  say(`      POST ${appUrl}/notify after revocation -> ${sentAfter.status}`);
  check(sentAfter.status === 401, 'the application still publishes after revocation');
  const removed = await removeAccount();
  say(`      owner-side cleanup: the throwaway account is deleted at ntfy.sh -> HTTP ${removed}`);
  check(removed === 200, 'the throwaway account could not be deleted at ntfy.sh');

  // ---------------------------------------------------------------- 5
  say('\n[5/5] Leak scan: every secret value against everything a model could read');
  const surfaces = {
    'tool results and errors': transcript.join('\n'),
    'audit log': fs.readFileSync(p.audit, 'utf8'),
    'application log': fs.readFileSync(path.join(p.logs, 'notifier.log'), 'utf8'),
    'demo output': printed.join('\n'),
    'application environment': appEnv,
    'Blindfold home on disk': readTree(home, { skip: [] }).text,
  };
  // The identity session, the account password and the access token.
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
  say('PASS on a real service. An account was created at ntfy.sh, used by an application through the gateway, its token revoked, and deleted.');
  say('      Places where a model can read a secret value: 0. The account password never left the vault.');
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
