// The broker daemon: the one process that holds the vault key, and only in
// memory. The owner starts it and types the master password; nothing on disk
// can open the vault. Agents reach it through the MCP server, which is a thin
// client of the control API below. The control API offers exactly the eight
// tools and nothing that returns a value, so reaching it directly gains nothing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { AuditLog } from './broker/audit.mjs';
import { Broker } from './broker/broker.mjs';
import { Gateway } from './broker/gateway.mjs';
import { loadRecipes } from './broker/recipes.mjs';
import { BlindfoldError } from './errors.mjs';
import { loadConfig, paths, vaultSpec, writeFileAtomic } from './home.mjs';
import { readOwnerSteps } from './owner-steps.mjs';
import { tools } from './tools.mjs';
import { openVault } from './vault/index.mjs';

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw new BlindfoldError('bad_input', 'The request is too large.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    const body = JSON.parse(text);
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return body;
  } catch {
    throw new BlindfoldError('bad_input', 'Tool arguments must be a JSON object.');
  }
}

export async function startDaemon({ home, masterPassword }) {
  const p = paths(home);
  const config = loadConfig(home);
  const recipes = await loadRecipes(config);
  const vault = await openVault(vaultSpec(home, config), masterPassword);
  const audit = new AuditLog(p.audit);
  const gateway = await new Gateway({ port: config.ports.gateway, config, vault, recipes, audit }).start();
  const broker = new Broker({ config, vault, audit, recipes, logsDir: p.logs, gateway, runDir: p.run, ownerSteps: () => readOwnerSteps(home) });
  const token = crypto.randomBytes(24).toString('hex');
  let onShutdown = () => {};

  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    // A web page in the owner's browser must not be able to drive the broker.
    if (req.headers.origin) return reply(403, { ok: false, error: { error: 'forbidden', message: 'Browser requests are not accepted.' } });
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/health') return reply(200, { ok: true, service: 'blindfold-broker' });
    const given = Buffer.from(String(req.headers['x-blindfold-token'] || ''));
    if (given.length !== token.length || !crypto.timingSafeEqual(given, Buffer.from(token))) {
      return reply(401, { ok: false, error: { error: 'unauthorized', message: 'Missing or wrong broker token.' } });
    }
    if (req.method === 'POST' && url.pathname === '/shutdown') {
      reply(200, { ok: true });
      return onShutdown();
    }
    const match = /^\/tool\/([a-z_]+)$/.exec(url.pathname);
    const tool = match && tools.find((t) => t.name === match[1]);
    if (req.method !== 'POST' || !tool) return reply(404, { ok: false, error: { error: 'unknown_tool', message: 'Blindfold has no such tool.' } });
    try {
      reply(200, { ok: true, result: await tool.run(broker, await readJson(req)) });
    } catch (err) {
      if (err instanceof BlindfoldError) return reply(200, { ok: false, error: err.toJSON() });
      console.error(err);
      reply(200, { ok: false, error: { error: 'internal_error', message: 'Blindfold hit an unexpected error. Details are in the broker log, not here.' } });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  writeFileAtomic(p.broker, JSON.stringify({ port, token, pid: process.pid }));

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await broker.stopTargets();
    await gateway.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    if (fs.existsSync(p.broker)) fs.rmSync(p.broker);
  };
  return { port, gatewayPort: gateway.port, close, set onShutdown(fn) { onShutdown = fn; } };
}
