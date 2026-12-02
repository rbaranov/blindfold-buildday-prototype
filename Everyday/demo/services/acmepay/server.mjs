#!/usr/bin/env node
// AcmePay: a local payment provider for the demo. It behaves like a real one
// where it matters for secrets: accounts with an account key, scoped API
// tokens (shown once, stored hashed), revocation, and webhooks signed with
// HMAC-SHA256 over "<timestamp>.<body>". Sign-up goes through an OpenID
// Connect identity provider ("Continue with AcmeID"), with PKCE and a verified
// RS256 ID token.
//
//   PORT=4010 ACMEID_URL=http://127.0.0.1:4000 ACMEPAY_DATA=./acmepay.json node demo/services/acmepay/server.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import { bearer, httpError, readJson, send, serve } from '../http-util.mjs';

const PORT = Number(process.env.PORT || 4010);
const DATA = process.env.ACMEPAY_DATA || null;
const SCOPES = ['payments:read', 'payments:write', 'refunds:write'];
// Scopes that need a verified business. Only a person can pass that verification.
const VERIFIED_ONLY = ['refunds:write'];
const ACMEID_URL = process.env.ACMEID_URL || null;
const SELF = `http://127.0.0.1:${PORT}`;
const CLIENT_ID = 'acmepay';
const TERMS_VERSION = '2026-12';
const pendingSignups = new Map();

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

// `verified` is true only when the e-mail was proven through the identity provider.
export function createAccount(email, name, { verified = false } = {}) {
  const existing = Object.values(state.accounts).find((a) => a.email === email);
  const accountKey = newSecret('acmepay_acct');
  if (existing) {
    // Only a sign-in proven by the identity provider may get a new key for an
    // existing account ("regenerate key"). An unauthenticated request never does.
    if (!verified) throw httpError(409, 'account_exists', 'An account with this e-mail already exists. Sign in through the identity provider.');
    existing.keyHash = hash(accountKey);
    save();
    return { account_id: existing.id, account_key: accountKey, email };
  }
  // `account.verified` is about the business, not the e-mail: it starts false and
  // only the verification step (POST /v1/account/verify) sets it.
  const account = { id: newId('acct'), email, name: name || email, keyHash: hash(accountKey), verified: false, createdAt: new Date().toISOString() };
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

async function verifyIdToken(idToken, nonce) {
  const [h, p, sig] = String(idToken || '').split('.');
  if (!h || !p || !sig) throw httpError(502, 'invalid_id_token', 'The identity provider returned a malformed ID token.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  if (header.alg !== 'RS256') throw httpError(502, 'invalid_id_token', 'Unexpected signing algorithm.');
  const { keys } = await (await fetch(`${ACMEID_URL}/jwks.json`, { signal: AbortSignal.timeout(5000) })).json();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw httpError(502, 'invalid_id_token', 'Unknown signing key.');
  const ok = crypto.createVerify('RSA-SHA256').update(`${h}.${p}`)
    .verify(crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(sig, 'base64url'));
  if (!ok) throw httpError(502, 'invalid_id_token', 'The ID token signature does not verify.');
  if (claims.iss !== ACMEID_URL || claims.aud !== CLIENT_ID) throw httpError(502, 'invalid_id_token', 'Wrong issuer or audience.');
  if (claims.nonce !== nonce) throw httpError(502, 'invalid_id_token', 'Nonce mismatch.');
  if (!(claims.exp > Date.now() / 1000)) throw httpError(502, 'invalid_id_token', 'The ID token has expired.');
  if (!claims.email || claims.email_verified !== true) throw httpError(502, 'invalid_id_token', 'No verified e-mail in the ID token.');
  return claims;
}

const routes = {
  'GET /health': (req, res) => send(res, 200, { ok: true, service: 'acmepay' }),

  // "Continue with AcmeID": start of the sign-up. The terms must be accepted explicitly.
  'GET /signup/start': (req, res, url) => {
    if (!ACMEID_URL) throw httpError(501, 'signup_unavailable', 'This AcmePay instance has no identity provider configured.');
    if (url.searchParams.get('accept_terms') !== 'true') {
      throw httpError(400, 'terms_not_accepted', `Signing up requires accept_terms=true (terms version ${TERMS_VERSION}).`);
    }
    const state = crypto.randomBytes(16).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(16).toString('base64url');
    pendingSignups.set(state, { verifier, nonce, expires: Date.now() + 120_000 });
    const authorize = new URL(`${ACMEID_URL}/authorize`);
    authorize.search = new URLSearchParams({
      response_type: 'code', client_id: CLIENT_ID, redirect_uri: `${SELF}/signup/callback`, scope: 'openid email profile',
      state, nonce, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    res.writeHead(302, { location: authorize.toString() });
    res.end();
  },

  'GET /signup/callback': async (req, res, url) => {
    const pending = pendingSignups.get(url.searchParams.get('state'));
    pendingSignups.delete(url.searchParams.get('state'));
    if (!pending || pending.expires < Date.now()) throw httpError(400, 'invalid_state', 'Unknown or expired sign-up.');
    if (!url.searchParams.get('code')) throw httpError(400, 'invalid_request', 'No authorization code.');
    let tokenResponse;
    try {
      tokenResponse = await fetch(`${ACMEID_URL}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code: url.searchParams.get('code'), client_id: CLIENT_ID,
          redirect_uri: `${SELF}/signup/callback`, code_verifier: pending.verifier,
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw httpError(502, 'identity_provider_unreachable', 'The identity provider does not answer.');
    }
    if (tokenResponse.status !== 200) throw httpError(502, 'identity_provider_error', `The identity provider refused the code (${tokenResponse.status}).`);
    const claims = await verifyIdToken((await tokenResponse.json()).id_token, pending.nonce);
    console.log(`signup: ${claims.email} via ${claims.iss}`);
    send(res, 201, { ...createAccount(claims.email, claims.name, { verified: true }), signed_up_with: claims.iss, terms_version: TERMS_VERSION });
  },

  // Direct sign-up with an unverified e-mail: what a human does by hand in the demo's "today" path.
  // It cannot touch an existing account.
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
    const gated = scopes.filter((s) => VERIFIED_ONLY.includes(s));
    if (gated.length && account.verified !== true) {
      throw httpError(403, 'verification_required', `The scope ${gated.join(', ')} needs a verified business. Complete verification in the dashboard.`);
    }
    const token = newSecret('acmepay_tok');
    const key = { id: newId('key'), account: account.id, scopes, hash: hash(token), revoked: false };
    state.keys[key.id] = key;
    save();
    send(res, 201, { id: key.id, token, scopes });
  },

  // Stands in for the business verification a person completes in the provider's
  // dashboard (identity documents). No agent tool of Blindfold calls it.
  'POST /v1/account/verify': (req, res) => {
    const account = requireAccount(req);
    account.verified = true;
    save();
    send(res, 200, { account_id: account.id, verified: true });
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
