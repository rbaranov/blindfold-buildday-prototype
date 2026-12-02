#!/usr/bin/env node
// The main scenario, end to end, without a model.
// This script is a real MCP client: it talks to the Blindfold MCP server over
// stdio and prints every request and response exactly as a model would see it.
// Exit code 0 means every check passed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { scan } from '../src/leakscan.mjs';
import { paths } from '../src/home.mjs';
import {
  checkNode, connectIdentity, createHome, projectDir, randomPassword, readTree, revealAll, sleep,
  startBrokerProcess, startNode, startServices, stopChild, waitHealthy,
} from './lib.mjs';

checkNode();

const printed = [];
const say = (line = '') => { printed.push(line); console.log(line); };
const step = (n, title) => say(`\n[${n}/6] ${title}`);
class DemoFailure extends Error {}
const check = (ok, what) => { if (!ok) throw new DemoFailure(what); };
const compact = (value) => JSON.stringify(value).replace(/"([a-z_]+)":/g, '$1:');

const vaultType = process.env.BLINDFOLD_VAULT || 'file';
if (!['file', 'kdbx'].includes(vaultType)) {
  console.error(`Unknown vault type "${vaultType}" in BLINDFOLD_VAULT.\nUse one of: file, kdbx.`);
  process.exit(2);
}
// BLINDFOLD_VAULT_MODULE=<path to an adapter module> runs the whole scenario on a plug-in vault.
const vaultModule = process.env.BLINDFOLD_VAULT_MODULE ? path.resolve(process.env.BLINDFOLD_VAULT_MODULE) : null;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-demo-'));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-workspace-'));
const cleanup = [];
let exitCode = 0;

async function post(url, body, headers = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, json };
}

async function receiptStatus(shopUrl, orderId) {
  for (let i = 0; i < 50; i += 1) {
    const order = await (await fetch(`${shopUrl}/orders/${orderId}`)).json();
    if (order.receipt !== 'pending' && order.receipt !== 'sent') return order.receipt;
    await sleep(100);
  }
  return 'pending';
}

async function orderStatus(shopUrl, orderId) {
  for (let i = 0; i < 50; i += 1) {
    const order = await (await fetch(`${shopUrl}/orders/${orderId}`)).json();
    if (order.status !== 'pending') return order.status;
    await sleep(100);
  }
  return 'pending';
}

try {
  say(`Blindfold demo. Node ${process.version}. No accounts, no Docker, no network beyond 127.0.0.1.`);
  say('Problem: coding agents build software on their own, then stop and wait for a human');
  say('to sign up for a service, create a token, create a webhook, put secrets on the server.');
  say(vaultModule
    ? `Vault: plug-in adapter ${path.basename(vaultModule)}, loaded from the configuration and pinned by SHA-256.`
    : `Vault: ${vaultType === 'kdbx' ? 'KeePass (KDBX) file' : "Blindfold's own encrypted file"}.`);

  // ---------------------------------------------------------------- 1
  step(1, 'One-time owner setup and local services');
  const masterPassword = randomPassword();
  const config = await createHome({ home, masterPassword, vaultType, vaultModule });
  const services = await startServices(home);
  cleanup.push(services.stop);
  await connectIdentity(home, masterPassword);
  const brokerProcess = await startBrokerProcess(home, masterPassword);
  cleanup.push(brokerProcess.stop);
  const shopUrl = `http://127.0.0.1:${config.ports.shop}`;
  const acmepayUrl = config.services.acmepay.baseUrl;
  const acmemailUrl = config.services.acmemail.baseUrl;
  say(`      vault created under a generated master password in ${home}`);
  say('      broker started: the vault key lives in its memory only, no key file exists');
  say(`      AcmePay (local payment provider) is up at ${acmepayUrl}, AcmeID (local identity provider) at ${config.identity.issuer}`);
  say(`      AcmeMail (local e-mail provider, shaped differently: key in x-acmemail-key, sha512 webhooks) is up at ${acmemailUrl}`);
  say('      owner identity connected; policy: the agent may register with "acmepay" and "acmemail" only');

  const bareShop = startNode(path.join(projectDir, 'demo', 'services', 'shop', 'server.mjs'),
    { PORT: String(config.ports.shop), ACMEPAY_URL: acmepayUrl, ACMEPAY_TOKEN: '', ACMEPAY_WEBHOOK_SECRET: '' },
    path.join(paths(home).logs, 'shop-before.log'));
  cleanup.push(() => stopChild(bareShop));
  check(await waitHealthy(`${shopUrl}/health`), 'the shop did not start');
  const before = await post(`${shopUrl}/checkout`, { item: 'coffee beans' });
  check(before.status === 503, `expected 503 from an unconfigured shop, got ${before.status}`);
  say(`      shop without secrets: POST /checkout -> ${before.status} ${before.json.error}`);
  await stopChild(bareShop);

  // ---------------------------------------------------------------- 2
  step(2, "Today's way (simulated): the agent stops and waits, the human does each step by hand");
  const today = [
    'agent: I need an AcmePay account. Please sign up and tell me when it is done.',
    'agent: Please create an API key in the AcmePay dashboard and paste it here.',
    'agent: Please create a webhook endpoint for the shop and paste its signing secret.',
    'agent: Please add both values to the server environment.',
  ];
  for (const line of today) say(`      ${line}`);
  // The human signs up by hand (a separate account) and creates the key in the "dashboard".
  // The tempting shortcut is then to paste the value to the agent or into .env.
  const manual = await post(`${acmepayUrl}/v1/accounts`, { email: 'human@example.test', name: 'Human' });
  check(manual.status === 201, 'could not create the account for the simulated manual path');
  const accountKey = manual.json.account_key;
  const pasted = await post(`${acmepayUrl}/v1/api-keys`, { scopes: ['payments:write'] }, { authorization: `Bearer ${accountKey}` });
  check(pasted.status === 201, 'could not create the token for the simulated manual path');
  const todayTranscript = [...today, `human (taking the shortcut): here is the key: ${pasted.json.token}`].join('\n');
  fs.writeFileSync(path.join(workspace, '.env'), `ACMEPAY_TOKEN=${pasted.json.token}\n`);
  const todayFindings = scan(
    { 'chat transcript': todayTranscript, 'workspace files': readTree(workspace).text },
    [{ ref: 'pasted token', value: pasted.json.token }],
  );
  const todayPlaces = new Set(todayFindings.map((f) => f.surface));
  check(todayPlaces.size === 2, 'the leak scan must find the pasted token in the transcript and in .env');
  say(`      stops waiting for a human: ${today.length}`);
  say(`      and if the human takes the shortcut and pastes the token: the model can read it in ${todayPlaces.size} places (${[...todayPlaces].join(', ')})`);
  await fetch(`${acmepayUrl}/v1/api-keys/${pasted.json.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${accountKey}` } });
  fs.rmSync(workspace, { recursive: true, force: true });

  // ---------------------------------------------------------------- 3
  step(3, 'With Blindfold (a real MCP client over stdio; this is everything a model would see)');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(projectDir, 'src', 'mcp', 'server.mjs')],
    env: { ...process.env, BLINDFOLD_HOME: home },
    stderr: 'inherit',
  });
  const client = new Client({ name: 'blindfold-demo', version: '0.1.0' });
  await client.connect(transport);
  cleanup.push(() => client.close());

  const transcript = [];
  let stops = 0;
  const toolList = await client.listTools();
  transcript.push(JSON.stringify(toolList));
  say(`      tools: ${toolList.tools.map((t) => t.name).join(', ')}`);

  async function call(name, args, { expectError = false, print = true } = {}) {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.map((c) => c.text).join('\n');
    transcript.push(JSON.stringify({ name, args }), text);
    let json;
    try { json = JSON.parse(text); } catch { json = { text }; }
    if (print !== 'custom') say(`      -> ${name} ${compact(args)}`);
    // A result that is not printed in full is still kept in the transcript for the leak scan.
    if (print !== 'custom') say(print ? `      <- ${compact(json)}` : `      <- (same shape as above) kinds: ${Object.keys(json.kinds || {}).join(', ')}; scopes: ${Object.values(json.kinds || {}).flatMap((k) => k.scopes_allowed || []).join(', ')}`);
    if (result.isError && !expectError) {
      stops += 1;
      throw new DemoFailure(`tool ${name} failed: ${json.message || text}`);
    }
    check(Boolean(result.isError) === expectError, `tool ${name}: expected ${expectError ? 'an error' : 'success'}`);
    return json;
  }

  // First, once: what will this task need, and does any of it need the owner?
  const pre = await call('preflight', { services: ['acmepay', 'acmemail'] }, { print: 'custom' });
  const ownerSteps = pre.services.flatMap((s) => s.needs_owner.map((n) => `${s.service}: ${n.blocks}`));
  check(pre.services.length === 2 && ownerSteps.length === 1 && pre.services.every((s) => s.can_do_now.length >= 3), 'preflight must show what Blindfold does itself and the one human-only step');
  say(`      -> preflight {services:["acmepay","acmemail"]}`);
  say(`      <- ${pre.summary}: Blindfold does ${pre.services.reduce((n, s) => n + s.can_do_now.length, 0)} things itself; only the owner can unblock: ${ownerSteps.join('; ')}`);
  const described = await call('describe_service', { service: 'acmepay' });
  check(described.kinds.api_token && described.kinds.webhook, 'describe_service must list both secret kinds');
  const registered = await call('register', { service: 'acmepay' });
  check(registered.status === 'registered', 'the agent must be able to register with a listed service');
  const token = await call('provision', { service: 'acmepay', kind: 'api_token', scopes: ['payments:write'] });
  const hook = await call('provision', { service: 'acmepay', kind: 'webhook', target: 'shop' });
  check(token.ref === 'vault://acmepay/api-token' && hook.ref === 'vault://acmepay/webhook-secret', 'unexpected references');
  // The second service: same four tools, a differently shaped provider.
  const describedMail = await call('describe_service', { service: 'acmemail' }, { print: false });
  check(describedMail.kinds.api_key && describedMail.kinds.webhook, 'describe_service must list both secret kinds of acmemail');
  const registeredMail = await call('register', { service: 'acmemail' });
  check(registeredMail.status === 'registered', 'the agent must be able to register with the second listed service');
  const mailKey = await call('provision', { service: 'acmemail', kind: 'api_key', scopes: ['mail:send'] });
  const mailHook = await call('provision', { service: 'acmemail', kind: 'webhook', target: 'shop' });
  check(mailKey.ref === 'vault://acmemail/api-key' && mailHook.ref === 'vault://acmemail/webhook-secret', 'unexpected references for acmemail');
  const delivered = await call('deliver', {
    target: 'shop',
    env: {
      ACMEPAY_TOKEN: token.ref, ACMEPAY_WEBHOOK_SECRET: hook.ref,
      ACMEMAIL_KEY: mailKey.ref, ACMEMAIL_WEBHOOK_SECRET: mailHook.ref,
    },
  });
  check(delivered.health === 'ok' && delivered.mode === 'proxy', 'the shop is not healthy after delivery');
  check(delivered.delivered.length === 4, 'one delivery must carry all four variables');

  // ---------------------------------------------------------------- 4
  step(4, 'End to end: the delivered values are real');
  const order = await post(`${shopUrl}/checkout`, { item: 'coffee beans', amount: 1999 });
  check(order.status === 201, `checkout failed with ${order.status}`);
  const status = await orderStatus(shopUrl, order.json.order_id);
  check(status === 'paid', `the order is "${status}", expected "paid"`);
  say(`      checkout -> payment ${order.json.payment_id} created -> signed webhook accepted -> order "${status}"`);
  const receipt = await receiptStatus(shopUrl, order.json.order_id);
  check(receipt === 'delivered', `the receipt is "${receipt}", expected "delivered"`);
  say(`      order paid -> receipt sent through AcmeMail (x-acmemail-key) -> sha512-signed webhook accepted -> receipt "${receipt}"`);
  const forged = await post(`${shopUrl}/webhooks/acmepay`,
    { type: 'payment.succeeded', data: { reference: order.json.order_id } },
    { 'acmepay-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'00'.repeat(32)}` });
  check(forged.status === 400, `a forged webhook must be rejected, got ${forged.status}`);
  say(`      forged webhook sent to the shop -> ${forged.status} ${forged.json.error}`);
  const forgedAtGateway = await post(`http://127.0.0.1:${config.ports.gateway}/in/shop/acmepay`,
    { type: 'payment.succeeded', data: { reference: order.json.order_id } },
    { 'acmepay-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'00'.repeat(32)}` });
  check(forgedAtGateway.status === 400, `the gateway must reject a forged webhook, got ${forgedAtGateway.status}`);
  say(`      forged webhook sent to the Blindfold gateway -> ${forgedAtGateway.status} ${forgedAtGateway.json.error}`);
  const forgedMail = await post(`http://127.0.0.1:${config.ports.gateway}/in/shop/acmemail`,
    { type: 'message.delivered', data: { reference: order.json.order_id } },
    { 'x-acmemail-signature': `sha512=${Buffer.alloc(64).toString('base64')}` });
  check(forgedMail.status === 400, `the gateway must reject a forged AcmeMail webhook, got ${forgedMail.status}`);
  say(`      forged AcmeMail webhook sent to the Blindfold gateway -> ${forgedMail.status} ${forgedMail.json.error}`);

  // ---------------------------------------------------------------- 5
  step(5, 'Limits the agent cannot cross, and revocation');
  const secrets = await revealAll(home, masterPassword); // owner side, before revocation clears the value
  await call('provision', { service: 'acmepay', kind: 'api_token', scopes: ['payouts:write'], name: 'wide-token' }, { expectError: true });
  await call('deliver', { target: 'shop', env: { ACMEPAY_TOKEN: 'vault://acmepay/account' } }, { expectError: true });
  const gated = await call('provision', { service: 'acmepay', kind: 'api_token', scopes: ['refunds:write'], name: 'refund-token' }, { expectError: true });
  check(gated.error === 'needs_owner', 'a scope behind a human-only step must be refused with needs_owner');
  const still = await post(`${shopUrl}/checkout`, { item: 'tea', amount: 500 });
  check(still.status === 201 && await orderStatus(shopUrl, still.json.order_id) === 'paid', 'a refused delivery must not break the running shop');
  say('      the three refused requests changed nothing: another checkout -> order "paid"');
  const takeover = await post(`${acmepayUrl}/v1/accounts`, { email: config.owner.email });
  const reissue = await post(`${config.identity.issuer}/v1/identities`, { email: config.owner.email, consent: ['acmepay'] });
  check(takeover.status === 409 && reissue.status === 409, 'the providers must not hand out the owner\'s account or identity to an unauthenticated caller');
  say(`      a local process asking the providers for the owner's account or identity -> ${takeover.status} ${takeover.json.error}, ${reissue.status} ${reissue.json.error}`);
  const realToken = secrets.find((s) => s.ref === token.ref).value;
  const pay = (bearer) => post(`${acmepayUrl}/v1/payments`, { amount: 100, reference: 'owner-side check' }, { authorization: `Bearer ${bearer}` });
  check((await pay(realToken)).status === 201, 'before revocation the provider must accept the real token');
  await call('revoke', { ref: token.ref });
  const refused = await pay(realToken);
  check(refused.status === 401, `after revocation the provider itself must refuse the real token, got ${refused.status}`);
  say(`      owner-side check at the provider with the real token: accepted before revoke, ${refused.status} ${refused.json.error} after`);
  const after = await post(`${shopUrl}/checkout`, { item: 'coffee beans', amount: 1999 });
  check(after.status === 502 && after.json.provider_status === 401, 'a revoked token must be refused');
  say(`      checkout through the shop after revocation -> ${after.json.provider_status}`);
  const statusText = await call('target_status', { target: 'shop' });
  check(statusText.status === 'running', 'target_status must report a running shop');

  // ---------------------------------------------------------------- 6
  step(6, 'Leak scan: every secret value against everything a model could read');
  const p = paths(home);
  const tree = readTree(projectDir);
  const surfaces = {
    'tool results and errors': transcript.join('\n'),
    'audit log': fs.readFileSync(p.audit, 'utf8'),
    'application log': fs.readFileSync(path.join(p.logs, 'shop.log'), 'utf8'),
    'provider logs': fs.readFileSync(path.join(config.demo.providersDir, 'acmepay.log'), 'utf8') + fs.readFileSync(path.join(config.demo.providersDir, 'acmeid.log'), 'utf8') + fs.readFileSync(path.join(config.demo.providersDir, 'acmemail.log'), 'utf8'),
    'demo output': printed.join('\n'),
    'workspace files': tree.text,
    'application environment': fs.readFileSync(path.join(p.run, 'shop.env.json'), 'utf8'),
    'Blindfold home on disk': readTree(home, { skip: [] }).text,
  };
  // The identity session, two account keys, two credentials and two webhook secrets.
  check(secrets.length === 7, `expected 7 secret values in the vault, found ${secrets.length}`);
  const findings = scan(surfaces, secrets);
  say(`      ${secrets.length} values x ${Object.keys(surfaces).length} surfaces (${Object.keys(surfaces).join(', ')}; ${tree.files} workspace files),`);
  say(`      raw, base64, hex and URL-encoded: ${findings.length} found`);
  for (const f of findings) say(`      LEAK: ${f.ref} (${f.form}) in ${f.surface}`);
  const leaky = secrets.find((s) => s.ref === token.ref);
  const planted = { ...surfaces, 'tool results and errors': `${surfaces['tool results and errors']}\n{"debug":"${Buffer.from(leaky.value).toString('base64')}"}` };
  const control = scan(planted, secrets);
  say(`      control: a planted base64 leak -> ${control.length > findings.length ? 'caught' : 'MISSED'}`);
  check(control.length > findings.length, 'the leak scan missed a planted leak, so its "0 found" proves nothing');
  check(findings.length === 0, 'a secret value is readable by the model');

  say('');
  say(`PASS. Stops waiting for a human: ${stops} (today: ${today.length}). Places where a model can read a secret value: 0.`);
  say('      The application holds local stand-ins only. No key file exists: every file in the Blindfold home was scanned too.');
  say('      One-time owner setup: a vault under a master password, an identity, a list of allowed services.');
  say('      See README.md for what is not protected.');
} catch (err) {
  exitCode = 1;
  console.log('');
  console.log(err instanceof DemoFailure ? `FAIL: ${err.message}` : `FAIL: ${err.message}\n${err.stack}`);
} finally {
  for (const fn of cleanup.reverse()) { try { await fn(); } catch { /* already gone */ } }
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  fs.rmSync(`${home}-demo-providers`, { recursive: true, force: true, maxRetries: 3 });
  process.exit(exitCode);
}
