#!/usr/bin/env node
// AcmePay: a local payment provider for the demo. It behaves like a real one
// where it matters for secrets: accounts with an account key, scoped API
// tokens (shown once, stored hashed), revocation, and webhooks signed with
// HMAC-SHA256 over "<timestamp>.<body>".
//
//   PORT=4010 ACMEPAY_DATA=./acmepay.json node examples/acmepay/server.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import { bearer, httpError, readJson, send, serve } from '../http-util.mjs';

const PORT = Number(process.env.PORT || 4010);
const DATA = process.env.ACMEPAY_DATA || null;
const SCOPES = ['payments:read', 'payments:write'];

let state = { accounts: {}, keys: {}, endpoints: {}, payments: {} };
if (DATA && fs.existsSync(DATA)) state = JSON.parse(fs.readFileSync(DATA, 'utf8'));

function save() {
  if (!DATA) return;
  fs.writeFileSync(`${DATA}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(`${DATA}.tmp`, DATA);
}

const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
const newSecret = (prefix) => `${prefix}_${crypto.randomBytes(24).toString('hex')}`;
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');

export function createAccount(email, name) {
  const existing = Object.values(state.accounts).find((a) => a.email === email);
  const accountKey = newSecret('acmepay_acct');
  if (existing) {
    // Signing up again rotates the account key, like "regenerate key" in a dashboard.
    existing.keyHash = hash(accountKey);
    save();
    return { account_id: existing.id, account_key: accountKey, email };
  }
  const account = { id: newId('acct'), email, name: name || email, keyHash: hash(accountKey), createdAt: new Date().toISOString() };
  state.accounts[account.id] = account;
  save();
  return { account_id: account.id, account_key: accountKey, email };
}

function requireAccount(req) {
  const key = bearer(req);
  const account = key && Object.values(state.accounts).find((a) => a.keyHash === hash(key));
  if (!account) throw httpError(401, 'unauthorized', 'A valid account key is required.');
  return account;
}

function requireToken(req, scope) {
  const token = bearer(req);
  const key = token && Object.values(state.keys).find((k) => k.hash === hash(token));
  if (!key || key.revoked) throw httpError(401, 'invalid_token', 'The API token is missing, unknown or revoked.');
  if (!key.scopes.includes(scope)) throw httpError(403, 'insufficient_scope', `This token lacks the scope ${scope}.`);
  return key;
}

async function deliverWebhooks(payment) {
  const endpoints = Object.values(state.endpoints).filter((e) => e.account === payment.account && !e.deleted);
  for (const endpoint of endpoints) {
    const body = JSON.stringify({
      type: 'payment.succeeded',
      data: { payment_id: payment.id, reference: payment.reference, amount: payment.amount, currency: payment.currency },
    });
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', endpoint.secret).update(`${t}.${body}`).digest('hex');
    try {
      const res = await fetch(endpoint.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'acmepay-signature': `t=${t},v1=${v1}` },
        body,
        signal: AbortSignal.timeout(5000),
      });
      console.log(`webhook ${endpoint.id} -> ${endpoint.url}: ${res.status}`);
    } catch (err) {
      console.log(`webhook ${endpoint.id} -> ${endpoint.url}: failed (${err.name})`);
    }
  }
}

const routes = {
  'GET /health': (req, res) => send(res, 200, { ok: true, service: 'acmepay' }),

  // Direct sign-up. Used by `setup` as the fallback when the agent does not register through AcmeID.
  'POST /v1/accounts': async (req, res) => {
    const { body } = await readJson(req);
    if (typeof body.email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(body.email)) {
      throw httpError(400, 'invalid_request', '"email" is required.');
    }
    send(res, 201, createAccount(body.email, body.name));
  },

  'POST /v1/api-keys': async (req, res) => {
    const account = requireAccount(req);
    const { body } = await readJson(req);
    const scopes = body.scopes;
    if (!Array.isArray(scopes) || scopes.length === 0 || scopes.some((s) => !SCOPES.includes(s))) {
      throw httpError(400, 'invalid_request', `"scopes" must be a non-empty list from: ${SCOPES.join(', ')}.`);
    }
    const token = newSecret('acmepay_tok');
    const key = { id: newId('key'), account: account.id, scopes, hash: hash(token), revoked: false };
    state.keys[key.id] = key;
    save();
    send(res, 201, { id: key.id, token, scopes });
  },

  'POST /v1/webhook-endpoints': async (req, res) => {
    const account = requireAccount(req);
    const { body } = await readJson(req);
    let url;
    try { url = new URL(body.url); } catch { throw httpError(400, 'invalid_request', '"url" must be an absolute URL.'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw httpError(400, 'invalid_request', '"url" must be http or https.');
    const endpoint = { id: newId('we'), account: account.id, url: url.toString(), secret: newSecret('whsec'), deleted: false };
    state.endpoints[endpoint.id] = endpoint;
    save();
    send(res, 201, { id: endpoint.id, url: endpoint.url, secret: endpoint.secret });
  },

  'POST /v1/payments': async (req, res) => {
    const key = requireToken(req, 'payments:write');
    const { body } = await readJson(req);
    if (!Number.isInteger(body.amount) || body.amount <= 0) {
      throw httpError(400, 'invalid_request', '"amount" must be a positive integer (minor units).');
    }
    const payment = {
      id: newId('pay'), account: key.account, amount: body.amount, currency: body.currency || 'USD',
      reference: String(body.reference || ''), status: 'succeeded', createdAt: new Date().toISOString(),
    };
    state.payments[payment.id] = payment;
    save();
    send(res, 201, { id: payment.id, status: payment.status, amount: payment.amount, currency: payment.currency });
    deliverWebhooks(payment);
  },
};

async function handler(req, res, url) {
  const route = routes[`${req.method} ${url.pathname}`];
  if (route) return route(req, res, url);

  let m;
  if (req.method === 'DELETE' && (m = /^\/v1\/api-keys\/([\w-]+)$/.exec(url.pathname))) {
    const account = requireAccount(req);
    const key = state.keys[m[1]];
    if (!key || key.account !== account.id) throw httpError(404, 'not_found', 'No such API key.');
    key.revoked = true;
    save();
    return send(res, 200, { id: key.id, revoked: true });
  }
  if (req.method === 'DELETE' && (m = /^\/v1\/webhook-endpoints\/([\w-]+)$/.exec(url.pathname))) {
    const account = requireAccount(req);
    const endpoint = state.endpoints[m[1]];
    if (!endpoint || endpoint.account !== account.id) throw httpError(404, 'not_found', 'No such webhook endpoint.');
    endpoint.deleted = true;
    save();
    return send(res, 200, { id: endpoint.id, deleted: true });
  }
  if (req.method === 'GET' && (m = /^\/v1\/payments\/([\w-]+)$/.exec(url.pathname))) {
    const key = requireToken(req, 'payments:read');
    const payment = state.payments[m[1]];
    if (!payment || payment.account !== key.account) throw httpError(404, 'not_found', 'No such payment.');
    return send(res, 200, { id: payment.id, status: payment.status, amount: payment.amount, reference: payment.reference });
  }
  throw httpError(404, 'not_found', `No route ${req.method} ${url.pathname}.`);
}

serve('AcmePay', PORT, handler);
