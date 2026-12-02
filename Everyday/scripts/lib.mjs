// Helpers shared by setup, services and demo: the owner's side of Blindfold.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recipes } from '../src/broker/index.mjs';
import { refOf } from '../src/broker/broker.mjs';
import { loadConfig, loadSessionKey, paths, writeFileAtomic } from '../src/home.mjs';
import { FileVault } from '../src/vault/file-vault.mjs';

export const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function checkNode() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) {
    console.error(`Blindfold needs Node.js 20 or newer. This is Node.js ${process.versions.node}.`);
    process.exit(1);
  }
}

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

/** Create the Blindfold home: configuration, an empty vault and the session key. */
export async function createHome({ home, masterPassword }) {
  const p = paths(home);
  fs.mkdirSync(p.home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(p.data, { recursive: true });
  const [acmepayPort, acmeidPort, shopPort] = [await freePort(), await freePort(), await freePort()];
  const config = {
    version: 1,
    owner: { email: 'owner@example.test', name: 'Demo Owner' },
    // The services the agent may register with, and accept terms for, on the owner's behalf.
    policy: { register: ['acmepay'] },
    // The owner's identity at the identity provider; the session lives in the vault.
    identity: { provider: 'acmeid', issuer: `http://127.0.0.1:${acmeidPort}`, ref: 'vault://identity/acmeid' },
    services: {
      acmepay: {
        baseUrl: `http://127.0.0.1:${acmepayPort}`,
        identityProvider: `http://127.0.0.1:${acmeidPort}`,
      },
    },
    // Delivery targets: the only commands that ever receive secret values.
    targets: {
      shop: {
        type: 'process',
        command: 'node',
        args: ['server.mjs'],
        cwd: path.join(projectDir, 'examples', 'shop'),
        port: shopPort,
        health: '/health',
        webhookPath: '/webhooks/acmepay',
        acceptsEnv: ['ACMEPAY_TOKEN', 'ACMEPAY_WEBHOOK_SECRET'],
        env: { ACMEPAY_URL: `http://127.0.0.1:${acmepayPort}` },
      },
    },
    ports: { acmepay: acmepayPort, acmeid: acmeidPort, shop: shopPort },
  };
  writeFileAtomic(p.config, JSON.stringify(config, null, 2));
  const key = FileVault.create(p.vault, masterPassword);
  writeFileAtomic(p.sessionKey, key.toString('hex'));
  return config;
}

export function ownerVault(home) {
  return new FileVault(paths(home).vault, loadSessionKey(home));
}

/** Owner-side only: read every stored value. Never reachable through MCP. */
export async function revealAll(home) {
  const vault = ownerVault(home);
  const out = [];
  for (const ref of await vault.list()) {
    const entry = await vault.get(ref);
    if (entry?.value) out.push({ ref, value: entry.value });
  }
  return out;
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

export function startNode(script, env, logFile) {
  const stdio = ['ignore', 'inherit', 'inherit'];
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

/** Start the local provider services for a Blindfold home. Returns a stop function. */
export async function startServices(home, { quiet = true } = {}) {
  const config = loadConfig(home);
  const p = paths(home);
  const children = [];
  const stop = async () => { for (const c of children) await stopChild(c); };
  const acmepayUrl = config.services.acmepay.baseUrl;
  const acmeidUrl = config.identity.issuer;
  children.push(startNode(path.join(projectDir, 'examples', 'acmeid', 'server.mjs'), {
    PORT: String(config.ports.acmeid),
    ACMEID_DATA: path.join(p.data, 'acmeid.json'),
    ACMEID_CLIENTS: JSON.stringify([{ client_id: 'acmepay', redirect_uri: `${acmepayUrl}/signup/callback` }]),
  }, quiet ? path.join(p.logs, 'acmeid.log') : null));
  children.push(startNode(path.join(projectDir, 'examples', 'acmepay', 'server.mjs'), {
    PORT: String(config.ports.acmepay),
    ACMEID_URL: acmeidUrl,
    ACMEPAY_DATA: path.join(p.data, 'acmepay.json'),
  }, quiet ? path.join(p.logs, 'acmepay.log') : null));
  for (const [name, url] of [['AcmeID', acmeidUrl], ['AcmePay', acmepayUrl]]) {
    if (!(await waitHealthy(`${url}/health`))) {
      await stop();
      throw new Error(`${name} did not start at ${url}. Is the port taken?${quiet ? ` See the logs in ${p.logs}.` : ''}`);
    }
  }
  return { config, stop, children };
}

/**
 * The owner signs in at the identity provider once and consents to the
 * services listed in policy.register. The session goes into the vault.
 */
export async function connectIdentity(home) {
  const config = loadConfig(home);
  const vault = ownerVault(home);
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

/** Fallback bootstrap: the owner's setup creates the provider account and stores its key. */
export async function seedAccount(home, service = 'acmepay') {
  const config = loadConfig(home);
  const vault = ownerVault(home);
  const ref = refOf(service, 'account');
  if (await vault.get(ref)) return ref;
  const made = await recipes[service].createAccountDirect(config.services[service], config.owner);
  await vault.set(ref, {
    ref, service, kind: 'account', value: made.value, providerId: made.providerId,
    via: 'owner setup', createdAt: new Date().toISOString(), revokedAt: null,
  });
  return ref;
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
        text += `\n--- ${full}\n${fs.readFileSync(full, 'utf8')}`;
        files += 1;
      }
    }
  };
  walk(dir);
  return { text, files };
}
