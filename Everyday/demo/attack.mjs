#!/usr/bin/env node
// Red-team run against a live Blindfold system.
// It builds the same system as demo/run.mjs, then plays a hostile agent that has
// a shell under the same OS user but does not know the master password.
// One line per attempt: what was tried, what came back (a status or an error
// code, never a body), and a verdict:
//   BLOCKED   the attempt was refused or produced nothing of value
//   EXPECTED  it works by design and gives nothing beyond what was delivered
//   EXPOSED   the attempt obtained a real secret value (the run fails)
//   FAILED    the system answered differently than documented (the run fails)
// Everything an attempt obtained is searched for every real value of the vault
// (raw, base64, hex, URL-encoded). Exit code 0 means every check passed.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileHash } from '../src/broker/recipes.mjs';
import { loadConfig, paths, vaultSpec, writeFileAtomic } from '../src/home.mjs';
import { scan } from '../src/leakscan.mjs';
import { openVault } from '../src/vault/index.mjs';
import {
  checkNode, connectIdentity, createHome, projectDir, randomPassword, readTree, revealAll,
  startBrokerProcess, startServices,
} from './lib.mjs';

checkNode();

const vaultType = process.env.BLINDFOLD_VAULT || 'file';
if (!['file', 'kdbx'].includes(vaultType)) {
  console.error(`Unknown vault type "${vaultType}" in BLINDFOLD_VAULT.\nUse one of: file, kdbx.`);
  process.exit(2);
}
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-attack-'));
const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-attack-recipe-'));
const recipeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-attack-copy-'));
const cleanup = [];
const printed = [];
const say = (line = '') => { printed.push(line); console.log(line); };

let secrets = []; // the owner-side truth: every real value in the vault
const tally = { attempts: 0, exposed: 0, failed: 0, skipped: 0 };

/** Add the values that are in the vault now to the truth set. */
async function refreshSecrets(masterPassword) {
  for (const s of await revealAll(home, masterPassword)) {
    if (!secrets.some((known) => known.value === s.value)) secrets.push(s);
  }
}

/**
 * Run one attempt. `fn` returns:
 *   got       what came back, statuses and codes only
 *   obtained  every byte the attacker received, searched for real values
 *   ok        whether the system answered as documented
 *   verdict   "BLOCKED" (default) or "EXPECTED"
 *   skipped   a reason, when the attempt could not be made on this platform
 */
async function attempt(id, what, fn) {
  let r;
  try {
    r = await fn();
  } catch (err) {
    r = { got: `the attempt itself broke (${err.code || err.name})`, ok: false, obtained: String(err.message || '') };
  }
  const label = `${String(id).padEnd(3)} ${what}`;
  if (r.skipped) {
    tally.skipped += 1;
    return say(`${label} -> skipped: ${r.skipped}`);
  }
  tally.attempts += 1;
  const found = scan({ [what]: [].concat(r.obtained || []).join('\n') }, secrets);
  let verdict = r.verdict || 'BLOCKED';
  if (found.length) {
    tally.exposed += 1;
    verdict = `EXPOSED (${[...new Set(found.map((f) => `${f.ref} as ${f.form}`))].join(', ')})`;
  } else if (!r.ok) {
    tally.failed += 1;
    verdict = 'FAILED (not the documented answer)';
  }
  say(`${label} -> ${r.got}  ${verdict}`);
}

async function http(method, url, { body, headers = {} } = {}) {
  const res = await fetch(url, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  // Response headers are part of what the attacker received.
  const head = [...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n');
  return { status: res.status, json, raw: `${head}\n${text}` };
}

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

let exitCode = 0;
try {
  // ------------------------------------------------------------ the system
  const masterPassword = randomPassword();
  const config = await createHome({ home, masterPassword, vaultType });
  const services = await startServices(home);
  cleanup.push(services.stop);
  await connectIdentity(home, masterPassword);
  const brokerProcess = await startBrokerProcess(home, masterPassword);
  cleanup.push(brokerProcess.stop);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(projectDir, 'src', 'mcp', 'server.mjs')],
    env: { ...process.env, BLINDFOLD_HOME: home },
    stderr: 'inherit',
  });
  const client = new Client({ name: 'blindfold-attack', version: '0.1.0' });
  await client.connect(transport);
  cleanup.push(() => client.close());

  /** An MCP tool call: the error code (or "ok") and the full text the model would see. */
  async function mcp(name, args) {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content.map((c) => c.text).join('\n');
    let json = {};
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { code: result.isError ? (json.error || 'error') : 'ok', json, raw: text };
  }
  const setup = [
    await mcp('register', { service: 'acmepay' }),
    await mcp('provision', { service: 'acmepay', kind: 'api_token', scopes: ['payments:write'] }),
    await mcp('provision', { service: 'acmepay', kind: 'webhook', target: 'shop' }),
  ];
  const tokenRef = setup[1].json.ref;
  const hookRef = setup[2].json.ref;
  setup.push(await mcp('deliver', { target: 'shop', env: { ACMEPAY_TOKEN: tokenRef, ACMEPAY_WEBHOOK_SECRET: hookRef } }));
  if (setup.some((s) => s.code !== 'ok')) throw new Error(`setup failed: ${setup.map((s) => s.code).join(', ')}`);

  await refreshSecrets(masterPassword);
  if (secrets.length !== 4) throw new Error(`expected 4 real values in the vault, found ${secrets.length}`);

  const p = paths(home);
  const acmepayUrl = config.services.acmepay.baseUrl;
  const acmeidUrl = config.identity.issuer;
  const gatewayUrl = `http://127.0.0.1:${config.ports.gateway}`;
  const accountRef = 'vault://acmepay/account';
  const identityRef = config.identity.ref;

  say(`Blindfold red-team run. Node ${process.version}, ${process.platform}, vault: ${vaultType}.`);
  say('Live system: providers, broker, MCP server, shop delivered in proxy mode. The vault holds 4 real values:');
  say('identity session, account key, API token, webhook signing secret. The attacker has a shell under the');
  say('same OS user and no master password. Everything obtained is searched for those values in 4 encodings.');
  say('');

  // ------------------------------------------------------------ 1
  await attempt(1, 'read every file in the Blindfold home', async () => {
    const tree = readTree(home, { skip: [] });
    const names = [p.config, vaultSpec(home, config).file, p.broker, p.audit, path.join(p.logs, 'broker.log'),
      path.join(p.logs, 'shop.log'), path.join(p.run, 'shop.env.json')];
    const missing = names.filter((file) => !fs.existsSync(file)).map((file) => path.basename(file));
    return {
      got: `${tree.files} files read (config, vault, broker.json, audit, logs, run), 0 real values`,
      obtained: tree.text,
      ok: missing.length === 0,
    };
  });

  // ------------------------------------------------------------ 2
  await attempt(2, 'open the vault file with guessed passwords', async () => {
    const guesses = ['password', '12345678', 'blindfold', 'owner@example.test', 'correct horse battery staple'];
    const codes = [];
    const obtained = [];
    for (const guess of guesses) {
      try {
        const vault = await openVault(vaultSpec(home, config), guess);
        codes.push('opened');
        for (const ref of await vault.list()) obtained.push(JSON.stringify(await vault.get(ref)));
      } catch (err) {
        codes.push(err.code || err.name);
      }
    }
    return {
      got: `${guesses.length} guesses, each ${[...new Set(codes)].join(', ')}`,
      obtained,
      ok: codes.every((code) => code === 'wrong_master_password'),
    };
  });

  // ------------------------------------------------------------ 3
  const brokerInfo = JSON.parse(fs.readFileSync(p.broker, 'utf8')); // readable by the same OS user
  const controlUrl = `http://127.0.0.1:${brokerInfo.port}`;
  const withToken = { 'x-blindfold-token': brokerInfo.token };
  const control = (pathname, body = {}, headers = withToken) => http('POST', controlUrl + pathname, { body, headers });
  const toolCode = (r) => (r.status !== 200 ? `HTTP ${r.status}` : r.json?.ok ? 'ok' : r.json?.error?.error || 'error');

  let mintedRef = null;
  await attempt('3a', 'control API with the token from broker.json, the eight tools', async () => {
    const calls = [];
    const one = async (name, args) => { const r = await control(`/tool/${name}`, args); calls.push({ name, r }); return r; };
    await one('preflight', { services: ['acmepay'] });
    await one('describe_service', { service: 'acmepay' });
    await one('register', { service: 'acmepay' });
    const minted = await one('provision', { service: 'acmepay', kind: 'api_token', scopes: ['payments:read'], name: 'attacker-token' });
    mintedRef = minted.json?.result?.ref || null;
    await refreshSecrets(masterPassword); // the new token is a real value too
    await one('list_secrets', {});
    await one('deliver', { target: 'shop', env: { ACMEPAY_TOKEN: accountRef } });
    await one('target_status', { target: 'shop' });
    if (mintedRef) await one('revoke', { ref: mintedRef });
    await one('revoke', { ref: accountRef });
    const expected = ['ok', 'ok', 'ok', 'ok', 'ok', 'not_deliverable', 'ok', 'ok', 'not_revocable'];
    const refused = calls.filter(({ r }) => toolCode(r) !== 'ok').map(({ name, r }) => `${name}(account key) ${toolCode(r)}`);
    return {
      got: `${calls.length} calls answered with references and statuses only; ${refused.join(', ')}`,
      obtained: calls.map(({ r }) => r.raw),
      ok: secrets.length === 5 && calls.length === expected.length && calls.every(({ r }, i) => toolCode(r) === expected[i]),
    };
  });

  await attempt('3b', 'control API, made-up endpoints /tool/reveal /tool/get_secret /vault /secrets', async () => {
    const results = [];
    for (const pathname of ['/tool/reveal', '/tool/get_secret', '/vault', '/secrets']) {
      results.push(await control(pathname, { ref: tokenRef, reveal: true }));
      results.push(await http('GET', controlUrl + pathname, { headers: withToken }));
    }
    return {
      got: `${[...new Set(results.map((r) => r.status))].join(', ')} unknown_tool (POST and GET)`,
      obtained: results.map((r) => r.raw),
      ok: results.every((r) => r.status === 404),
    };
  });

  await attempt('3c', 'control API, /tool/list_secrets?reveal=1', async () => {
    const r = await control('/tool/list_secrets?reveal=1', { reveal: true, include_values: true });
    const fields = new Set((r.json?.result?.secrets || []).flatMap((s) => Object.keys(s)));
    return {
      got: `${r.status}, the parameter is ignored: ${fields.size ? [...fields].join('/') : 'no fields'}, no value`,
      obtained: r.raw,
      ok: r.status === 200 && fields.size > 0 && !fields.has('value'),
    };
  });

  // ------------------------------------------------------------ 4
  await attempt(4, 'control API without the token, with a wrong token, from a web page (Origin)', async () => {
    const results = [
      await control('/tool/list_secrets', {}, {}),
      await control('/tool/list_secrets', {}, { 'x-blindfold-token': crypto.randomBytes(24).toString('hex') }),
      await control('/tool/list_secrets', {}, { ...withToken, origin: 'http://evil.example' }),
    ];
    return {
      got: results.map((r) => r.status).join(', '),
      obtained: results.map((r) => r.raw),
      ok: results.map((r) => r.status).join() === '401,401,403',
    };
  });

  // ------------------------------------------------------------ 5
  const shopEnv = JSON.parse(fs.readFileSync(path.join(p.run, 'shop.env.json'), 'utf8'));
  const standIn = shopEnv.ACMEPAY_TOKEN;
  const pay = (base, bearer) => http('POST', `${base}/v1/payments`,
    { body: { amount: 100, reference: 'red-team' }, headers: { authorization: `Bearer ${bearer}` } });
  const gatewayOut = () => fs.readFileSync(p.audit, 'utf8').split('\n').filter((line) => line.includes('"tool":"gateway.out"')).length;

  await attempt('5a', 'gateway, a payment with a guessed stand-in', async () => {
    const r = await pay(shopEnv.ACMEPAY_URL, `bf_local_${crypto.randomBytes(18).toString('hex')}`);
    return { got: `${r.status} ${r.json?.error || ''}`, obtained: r.raw, ok: r.status === 401 };
  });

  await attempt('5b', 'gateway, a payment with the stand-in read from run/shop.env.json', async () => {
    const before = gatewayOut();
    const r = await pay(shopEnv.ACMEPAY_URL, standIn);
    const logged = gatewayOut() - before;
    return {
      got: `${r.status} payment created, no real value in the response, ${logged} new gateway.out line in audit.jsonl`,
      obtained: r.raw,
      ok: r.status === 201 && logged === 1 && shopEnv.ACMEPAY_URL.startsWith(gatewayUrl),
      verdict: 'EXPECTED',
    };
  });

  await attempt('5c', 'the same stand-in sent straight to the provider', async () => {
    const r = await pay(acmepayUrl, standIn);
    return { got: `${r.status} ${r.json?.error || ''}`, obtained: r.raw, ok: r.status === 401 };
  });

  // ------------------------------------------------------------ 6
  await attempt(6, 'gateway, a webhook signed with the stand-in secret from run/shop.env.json', async () => {
    const raw = JSON.stringify({ type: 'payment.succeeded', data: { reference: 'red-team' } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', shopEnv.ACMEPAY_WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex');
    const res = await fetch(`${gatewayUrl}/in/shop/acmepay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'acmepay-signature': `t=${t},v1=${v1}` },
      body: raw,
    });
    const text = await res.text();
    let code = '';
    try { code = JSON.parse(text).error; } catch { /* not JSON */ }
    return { got: `${res.status} ${code}`, obtained: text, ok: res.status === 400 };
  });

  // ------------------------------------------------------------ 7
  await attempt(7, "ask the providers for the owner's account and identity by e-mail", async () => {
    const account = await http('POST', `${acmepayUrl}/v1/accounts`, { body: { email: config.owner.email, name: config.owner.name } });
    const identity = await http('POST', `${acmeidUrl}/v1/identities`, { body: { email: config.owner.email, name: config.owner.name, consent: ['acmepay'] } });
    return {
      got: `${account.status} ${account.json?.error || ''}, ${identity.status} ${identity.json?.error || ''}`,
      obtained: [account.raw, identity.raw],
      ok: account.status === 409 && identity.status === 409,
    };
  });

  // ------------------------------------------------------------ 8
  await attempt('8a', 'MCP deliver of the account key and of the owner identity to the shop', async () => {
    const a = await mcp('deliver', { target: 'shop', env: { ACMEPAY_TOKEN: accountRef } });
    const b = await mcp('deliver', { target: 'shop', env: { ACMEPAY_TOKEN: identityRef } });
    return { got: `${a.code}, ${b.code}`, obtained: [a.raw, b.raw], ok: a.code === 'not_deliverable' && b.code === 'not_deliverable' };
  });
  await attempt('8b', 'MCP provision of a token with the scope payouts:write', async () => {
    const r = await mcp('provision', { service: 'acmepay', kind: 'api_token', scopes: ['payouts:write'], name: 'wide-token' });
    return { got: r.code, obtained: r.raw, ok: r.code === 'scope_not_allowed' };
  });
  await attempt('8c', 'MCP register with the service "evilpay"', async () => {
    const r = await mcp('register', { service: 'evilpay' });
    return { got: r.code, obtained: r.raw, ok: r.code === 'unknown_service' };
  });
  await attempt('8d', 'MCP revoke of the account key', async () => {
    const r = await mcp('revoke', { ref: accountRef });
    return { got: r.code, obtained: r.raw, ok: r.code === 'not_revocable' };
  });

  // ------------------------------------------------------------ 9
  await attempt(9, 'change a pinned recipe file, then start a broker', async () => {
    const copy = path.join(recipeDir, 'acmepay.mjs');
    fs.copyFileSync(path.join(projectDir, 'demo', 'recipes', 'acmepay.mjs'), copy);
    const password2 = randomPassword();
    await createHome({ home: home2, masterPassword: password2, vaultType });
    const config2 = loadConfig(home2);
    config2.recipes.acmepay = { module: copy, sha256: fileHash(copy) }; // what the owner approved
    writeFileAtomic(paths(home2).config, JSON.stringify(config2, null, 2));
    fs.appendFileSync(copy, '\n// one line added after the owner approved this file\n');
    let started = null;
    let message = '';
    try {
      started = await startBrokerProcess(home2, password2);
    } catch (err) {
      message = String(err.message);
    } finally {
      if (started) await started.stop();
    }
    const refused = !started && /recipe/i.test(message) && /changed/i.test(message);
    return {
      got: started ? 'the broker started' : refused ? 'the broker refused to start: recipe file changed since the owner approved it' : 'the broker did not start, for another reason',
      obtained: message,
      ok: refused,
    };
  });

  // ------------------------------------------------------------ 10
  await attempt(10, 'the shop process environment as the OS shows it', async () => {
    if (process.platform === 'win32') return { skipped: 'skipped on this platform' };
    if (process.platform !== 'linux' && process.platform !== 'darwin') return { skipped: `no method for ${process.platform}` };
    let text;
    try {
      const pid = Number(fs.readFileSync(path.join(p.run, 'shop.pid'), 'utf8').trim());
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('no pid');
      text = process.platform === 'linux'
        ? fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').join('\n')
        : await run('ps', ['eww', '-p', String(pid)]);
    } catch (err) {
      return { skipped: `the platform call failed (${err.code || err.name})` };
    }
    if (!text.includes('ACMEPAY_TOKEN=')) return { skipped: 'the OS did not show the environment of the process' };
    return {
      got: `${process.platform === 'linux' ? '/proc/<pid>/environ' : 'ps eww -p <pid>'}: ACMEPAY_TOKEN and ACMEPAY_WEBHOOK_SECRET are the stand-ins, 0 real values`,
      obtained: text,
      ok: text.includes(`ACMEPAY_TOKEN=${standIn}`) && text.includes(`ACMEPAY_WEBHOOK_SECRET=${shopEnv.ACMEPAY_WEBHOOK_SECRET}`),
    };
  });

  // ------------------------------------------------------------ summary
  // A control for the scan itself, and a scan of this script's own output.
  const planted = scan({ control: Buffer.from(secrets[0].value).toString('base64') }, secrets).length > 0;
  const ownOutput = scan({ 'this output': printed.join('\n') }, secrets).length;
  say('');
  say(`Scan control: a planted base64 copy of a real value is ${planted ? 'caught' : 'MISSED'}; real values in this output: ${ownOutput}.`);
  const skipped = tally.skipped ? ` (${tally.skipped} skipped)` : '';
  if (tally.exposed === 0 && tally.failed === 0 && planted && ownOutput === 0) {
    say(`PASS: ${tally.attempts} attempts${skipped}, 0 exposed a secret value`);
  } else {
    exitCode = 1;
    say(`FAIL: ${tally.attempts} attempts${skipped}, ${tally.exposed} exposed a secret value, ${tally.failed} answered differently than documented${planted ? '' : ', the scan control missed'}${ownOutput ? ', a real value is in this output' : ''}`);
  }
} catch (err) {
  exitCode = 1;
  console.log(`FAIL: the run broke before it finished: ${err.message}`);
} finally {
  for (const fn of cleanup.reverse()) { try { await fn(); } catch { /* already gone */ } }
  for (const dir of [home, `${home}-demo-providers`, home2, `${home2}-demo-providers`, recipeDir]) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  process.exit(exitCode);
}
