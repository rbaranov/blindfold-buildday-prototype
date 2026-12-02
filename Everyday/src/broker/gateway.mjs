// The gateway is how an application uses a secret without holding it.
//
// Outbound: the application gets a local stand-in token and a local URL.
// It calls  http://127.0.0.1:<gateway>/out/<service>/...  with the stand-in;
// the gateway swaps in the real credential and forwards the request to the
// provider. The real token never enters the application's environment, its
// memory, its logs or `ps`.
//
// Inbound: the provider sends webhooks to  /in/<target>/<service>. The gateway
// verifies the provider's signature with the real signing secret, signs the
// same body again with a local stand-in secret, and forwards it to the
// application. The application verifies webhooks exactly as it would in
// production, with a secret that is worthless outside this machine.
//
// A stand-in that leaks (through code the agent wrote, a log, a crash dump)
// cannot be used anywhere else, and stops working when the reference is revoked.
import crypto from 'node:crypto';
import http from 'node:http';
import { redact } from '../leakscan.mjs';

const LIMIT = 1024 * 1024;

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMIT) throw Object.assign(new Error('too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export class Gateway {
  #tokens = new Map(); // stand-in token -> { ref, service, target }
  #hooks = new Map(); // "target/service" -> { ref, localSecret, forwardUrl }
  #server = null;

  constructor({ port, config, vault, recipes, audit }) {
    this.port = port;
    this.config = config;
    this.vault = vault;
    this.recipes = recipes;
    this.audit = audit;
  }

  outUrl(service) {
    return `http://127.0.0.1:${this.port}/out/${service}`;
  }

  inUrl(target, service) {
    return `http://127.0.0.1:${this.port}/in/${target}/${service}`;
  }

  /** A stand-in for an outbound credential, valid only at this gateway. */
  grantToken(ref, service, target) {
    const standIn = `bf_local_${crypto.randomBytes(18).toString('hex')}`;
    this.#tokens.set(standIn, { ref, service, target });
    return standIn;
  }

  /** A stand-in signing secret for webhooks forwarded to one target. */
  grantWebhook(ref, service, target, forwardUrl) {
    const localSecret = `bf_local_whsec_${crypto.randomBytes(18).toString('hex')}`;
    this.#hooks.set(`${target}/${service}`, { ref, localSecret, forwardUrl });
    return localSecret;
  }

  /** Forget every stand-in of a target (before it is started again). */
  revokeTarget(target) {
    for (const [standIn, grant] of this.#tokens) if (grant.target === target) this.#tokens.delete(standIn);
    for (const key of this.#hooks.keys()) if (key.startsWith(`${target}/`)) this.#hooks.delete(key);
  }

  async start() {
    this.#server = http.createServer((req, res) => {
      this.#handle(req, res).catch((err) => {
        if (!res.headersSent) send(res, err.status || 500, { error: err.status === 413 ? 'payload_too_large' : 'gateway_error' });
        else res.end();
      });
    });
    await new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(this.port, '127.0.0.1', resolve);
    });
    this.port = this.#server.address().port;
    return this;
  }

  async close() {
    if (!this.#server) return;
    this.#server.closeAllConnections?.();
    await new Promise((resolve) => this.#server.close(resolve));
    this.#server = null;
  }

  async #handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const out = /^\/out\/([a-z0-9-]+)(\/.*)?$/.exec(url.pathname);
    if (out) return this.#outbound(req, res, out[1], (out[2] || '/') + url.search);
    const inbound = /^\/in\/([a-z0-9-]+)\/([a-z0-9-]+)$/.exec(url.pathname);
    if (inbound && req.method === 'POST') return this.#inbound(req, res, inbound[1], inbound[2]);
    return send(res, 404, { error: 'not_found' });
  }

  /**
   * The grant behind the stand-in the application presented. Where a credential
   * travels is the recipe's knowledge: each credential kind may say how to
   * `extract` it from the request headers; without that it is a Bearer token.
   */
  #grantFor(recipe, service, headers) {
    if (!recipe?.kinds) return null;
    for (const kind of Object.values(recipe.kinds)) {
      if (kind.role !== 'credential') continue;
      let presented;
      try {
        presented = typeof kind.extract === 'function'
          ? kind.extract(headers)
          : /^Bearer\s+(\S+)$/.exec(headers.authorization || '')?.[1];
      } catch {
        continue;
      }
      if (typeof presented !== 'string' || !presented) continue;
      const grant = this.#tokens.get(presented);
      if (grant && grant.service === service) return grant;
    }
    return null;
  }

  async #outbound(req, res, service, path) {
    const recipe = this.recipes[service];
    const grant = this.#grantFor(recipe, service, req.headers);
    const base = this.config.services?.[service]?.baseUrl;
    if (!grant || !base) {
      return send(res, 401, { error: 'unknown_local_token', message: 'This gateway does not know that token for this service.' });
    }
    const entry = await this.vault.get(grant.ref);
    if (!entry?.value || typeof recipe.kinds[entry.kind]?.inject !== 'function') {
      this.audit?.record('gateway.out', { target: grant.target, service, method: req.method, path, ref: grant.ref }, { ok: false, status: 401, reason: 'revoked' });
      return send(res, 401, { error: 'invalid_token', message: 'The credential behind this local token was revoked.' });
    }
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
    // Only these headers go to the provider. The header in which the application
    // presented its stand-in is never forwarded: `inject` sets the real credential.
    const headers = {};
    for (const name of ['content-type', 'accept', 'idempotency-key']) if (req.headers[name]) headers[name] = req.headers[name];
    recipe.kinds[entry.kind].inject(headers, entry.value);
    let upstream;
    try {
      upstream = await fetch(base + path, { method: req.method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    } catch {
      return send(res, 502, { error: 'service_unreachable', message: `${service} does not answer.` });
    }
    // A provider that echoes the credential must not hand it to the application.
    const text = redact(await upstream.text(), [{ ref: grant.ref, value: entry.value }]);
    this.audit?.record('gateway.out', { target: grant.target, service, method: req.method, path, ref: grant.ref }, { ok: upstream.ok, status: upstream.status });
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
    res.end(text);
  }

  async #inbound(req, res, target, service) {
    const hook = this.#hooks.get(`${target}/${service}`);
    const recipe = this.recipes[service];
    if (!hook || !recipe) return send(res, 404, { error: 'no_such_webhook' });
    const raw = (await readBody(req)).toString('utf8');
    const entry = await this.vault.get(hook.ref);
    const spec = entry && recipe.kinds[entry.kind];
    if (!entry?.value || !spec.verify(req.headers, raw, entry.value)) {
      this.audit?.record('gateway.in', { target, service, ref: hook.ref }, { ok: false, status: 400, reason: 'bad signature' });
      return send(res, 400, { error: 'invalid_signature', message: 'The webhook signature does not match.' });
    }
    let forwarded;
    try {
      forwarded = await fetch(hook.forwardUrl, {
        method: 'POST',
        headers: { 'content-type': req.headers['content-type'] || 'application/json', ...spec.sign(raw, hook.localSecret) },
        body: raw,
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      return send(res, 502, { error: 'target_unreachable', message: `Target "${target}" does not answer.` });
    }
    this.audit?.record('gateway.in', { target, service, ref: hook.ref }, { ok: forwarded.ok, status: forwarded.status });
    res.writeHead(forwarded.status, { 'content-type': forwarded.headers.get('content-type') || 'application/json' });
    res.end(await forwarded.text());
  }
}
