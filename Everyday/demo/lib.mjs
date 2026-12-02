// Helpers of the local demonstration: a Blindfold home configured for the demo
// services (AcmeID, AcmePay, AcmeMail, the shop), and starting and stopping them.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileHash } from '../src/broker/recipes.mjs';
import { loadConfig, paths, vaultSpec, writeFileAtomic } from '../src/home.mjs';
import { checkNode, ownerVault, revealAll } from '../src/owner.mjs';
import { createVault } from '../src/vault/index.mjs';

export { checkNode, ownerVault, revealAll };

export const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Create the Blindfold home: configuration and an empty vault. No key is written anywhere. */
export async function createHome({ home, masterPassword, vaultType = 'file', vaultModule = null }) {
  const p = paths(home);
  fs.mkdirSync(p.home, { recursive: true, mode: 0o700 });
  // The demo providers are "somebody else's servers": their databases and logs
  // live in their own folder, not in the Blindfold home.
  const providersDir = `${path.resolve(home)}-demo-providers`;
  fs.mkdirSync(providersDir, { recursive: true, mode: 0o700 });
  const ports = {};
  for (const name of ['acmepay', 'acmemail', 'acmeid', 'shop', 'gateway']) ports[name] = await freePort();
  // A service is one recipe file plus the configuration below.
  const recipe = (name) => {
    const module = path.join(projectDir, 'demo', 'recipes', `${name}.mjs`);
    return { module, sha256: fileHash(module) };
  };
  const config = {
    version: 1,
    owner: { email: 'owner@example.test', name: 'Demo Owner' },
    // Which vault adapter holds the secrets: "file" (Blindfold's own encrypted file) or "kdbx" (KeePass).
    // Or a third-party adapter as a plug-in: "module" with its path, pinned by SHA-256.
    vault: vaultModule
      ? { type: 'module', module: path.resolve(vaultModule), sha256: fileHash(path.resolve(vaultModule)), file: 'vault.plugin' }
      : vaultType === 'kdbx' ? { type: 'kdbx', file: 'vault.kdbx' } : { type: 'file', file: 'vault.json' },
    // Service recipes, pinned by content hash: a changed file is refused.
    recipes: { acmepay: recipe('acmepay'), acmemail: recipe('acmemail') },
    // The services the agent may register with, and accept terms for, on the owner's behalf.
    policy: { register: ['acmepay', 'acmemail'] },
    // The owner's identity at the identity provider; the session lives in the vault.
    identity: { provider: 'acmeid', issuer: `http://127.0.0.1:${ports.acmeid}`, ref: 'vault://identity/acmeid' },
    services: {
      acmepay: {
        baseUrl: `http://127.0.0.1:${ports.acmepay}`,
        identityProvider: `http://127.0.0.1:${ports.acmeid}`,
      },
      acmemail: {
        baseUrl: `http://127.0.0.1:${ports.acmemail}`,
        identityProvider: `http://127.0.0.1:${ports.acmeid}`,
      },
    },
    // Delivery targets: the only commands Blindfold ever starts with secrets.
    // mode "proxy": the application gets local stand-ins and reaches the provider
    // through the Blindfold gateway; the real values never leave the broker.
    targets: {
      shop: {
        type: 'process',
        mode: 'proxy',
        command: 'node',
        args: ['server.mjs'],
        cwd: path.join(projectDir, 'demo', 'services', 'shop'),
        port: ports.shop,
        health: '/health',
        webhookPath: '/webhooks/acmepay',
        // One path per provider that sends webhooks to this application.
        webhookPaths: { acmepay: '/webhooks/acmepay', acmemail: '/webhooks/acmemail' },
        acceptsEnv: ['ACMEPAY_TOKEN', 'ACMEPAY_WEBHOOK_SECRET', 'ACMEMAIL_KEY', 'ACMEMAIL_WEBHOOK_SECRET'],
        serviceUrlEnv: { acmepay: 'ACMEPAY_URL', acmemail: 'ACMEMAIL_URL' },
      },
    },
    ports,
    demo: { providersDir },
  };
  writeFileAtomic(p.config, JSON.stringify(config, null, 2));
  await createVault(vaultSpec(home, config), masterPassword);
  return config;
}

export async function waitHealthy(url, ms = 10000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  return false;
}

export function startNode(script, env, logFile, { stdin = 'ignore' } = {}) {
  const stdio = [stdin, 'inherit', 'inherit'];
  let fd = null;
  if (logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fd = fs.openSync(logFile, 'a');
    stdio[1] = fd;
    stdio[2] = fd;
  }
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio, windowsHide: true });
  if (fd !== null) fs.closeSync(fd);
  return child;
}

export async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([gone, sleep(3000)]);
}

/** Start the local provider services (AcmeID, AcmePay, AcmeMail) for a Blindfold home. Returns a stop function. */
export async function startServices(home, { quiet = true } = {}) {
  const config = loadConfig(home);
  const dir = config.demo.providersDir;
  const children = [];
  const stop = async () => { for (const c of children) await stopChild(c); };
  const acmepayUrl = config.services.acmepay.baseUrl;
  // A home set up before AcmeMail existed has no such service: it keeps working with AcmePay alone.
  const acmemailUrl = config.services.acmemail?.baseUrl || null;
  const acmeidUrl = config.identity.issuer;
  children.push(startNode(path.join(projectDir, 'demo', 'services', 'acmeid', 'server.mjs'), {
    PORT: String(config.ports.acmeid),
    ACMEID_DATA: path.join(dir, 'acmeid.json'),
    ACMEID_CLIENTS: JSON.stringify([
      { client_id: 'acmepay', redirect_uri: `${acmepayUrl}/signup/callback` },
      ...(acmemailUrl ? [{ client_id: 'acmemail', redirect_uri: `${acmemailUrl}/signup/callback` }] : []),
    ]),
  }, quiet ? path.join(dir, 'acmeid.log') : null));
  children.push(startNode(path.join(projectDir, 'demo', 'services', 'acmepay', 'server.mjs'), {
    PORT: String(config.ports.acmepay),
    ACMEID_URL: acmeidUrl,
    ACMEPAY_DATA: path.join(dir, 'acmepay.json'),
  }, quiet ? path.join(dir, 'acmepay.log') : null));
  if (acmemailUrl) {
    children.push(startNode(path.join(projectDir, 'demo', 'services', 'acmemail', 'server.mjs'), {
      PORT: String(config.ports.acmemail),
      ACMEID_URL: acmeidUrl,
      ACMEMAIL_DATA: path.join(dir, 'acmemail.json'),
    }, quiet ? path.join(dir, 'acmemail.log') : null));
  }
  for (const [name, url] of [['AcmeID', acmeidUrl], ['AcmePay', acmepayUrl], ...(acmemailUrl ? [['AcmeMail', acmemailUrl]] : [])]) {
    if (!(await waitHealthy(`${url}/health`))) {
      await stop();
      throw new Error(`${name} did not start at ${url}. Is the port taken?${quiet ? ` See the logs in ${dir}.` : ''}`);
    }
  }
  return { config, stop, children };
}

/**
 * Start the broker daemon as its own process and hand it the master password
 * on stdin (not in the environment, not on the command line).
 */
export async function startBrokerProcess(home, masterPassword) {
  const p = paths(home);
  if (fs.existsSync(p.broker)) fs.rmSync(p.broker); // stale file from a broker that is gone
  const env = { BLINDFOLD_HOME: home };
  const child = startNode(path.join(projectDir, 'src', 'daemon-main.mjs'), env, path.join(p.logs, 'broker.log'), { stdin: 'pipe' });
  child.stdin.end(`${masterPassword}\n`);
  let info = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && child.exitCode === null) {
    if (fs.existsSync(p.broker)) {
      try { info = JSON.parse(fs.readFileSync(p.broker, 'utf8')); break; } catch { /* being written */ }
    }
    await sleep(50);
  }
  if (!info) {
    await stopChild(child);
    const log = fs.existsSync(path.join(p.logs, 'broker.log')) ? fs.readFileSync(path.join(p.logs, 'broker.log'), 'utf8').trim() : '';
    throw new Error(`The Blindfold broker did not start.${log ? ` ${log.split('\n').slice(-2).join(' ')}` : ''}`);
  }
  const stop = async () => {
    try {
      await fetch(`http://127.0.0.1:${info.port}/shutdown`, { method: 'POST', headers: { 'x-blindfold-token': info.token }, signal: AbortSignal.timeout(3000) });
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(5000)]);
    } catch { /* already gone */ }
    await stopChild(child);
  };
  return { child, info, stop };
}

/**
 * The owner signs in at the identity provider once and consents to the
 * services listed in policy.register. The session goes into the vault.
 */
export async function connectIdentity(home, masterPassword) {
  const config = loadConfig(home);
  const vault = await ownerVault(home, masterPassword);
  if (await vault.get(config.identity.ref)) return config.identity.ref;
  const res = await fetch(`${config.identity.issuer}/v1/identities`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: config.owner.email, name: config.owner.name, consent: config.policy.register }),
  });
  if (res.status !== 201) throw new Error(`The identity provider refused to create the identity (HTTP ${res.status}).`);
  const made = await res.json();
  await vault.set(config.identity.ref, {
    ref: config.identity.ref, service: 'identity', kind: 'identity', value: made.session, providerId: made.sub,
    createdAt: new Date().toISOString(), revokedAt: null,
  });
  return config.identity.ref;
}

export function randomPassword() {
  return crypto.randomBytes(18).toString('base64url');
}

/** All text files of a folder, for the leak scan. Skips dependencies and VCS data. */
export function readTree(dir, { skip = ['node_modules', '.git'], maxBytes = 2 * 1024 * 1024 } = {}) {
  let text = '';
  let files = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (skip.includes(entry.name)) continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && fs.statSync(full).size <= maxBytes) {
        text += `\n--- ${full}\n${fs.readFileSync(full, 'latin1')}`;
        files += 1;
      }
    }
  };
  walk(dir);
  return { text, files };
}
