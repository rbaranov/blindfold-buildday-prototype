#!/usr/bin/env node
// AcmeMail: a local transactional e-mail provider for the demo. It is shaped
// differently from AcmePay where it matters for secrets:
//   - API keys travel in the header `x-acmemail-key`, not `Authorization: Bearer`;
//   - keys carry permissions (`mail:send`, `mail:read`), are shown once and stored hashed;
//   - webhooks are signed with HMAC-SHA512 over the raw body, base64, no timestamp:
//     `x-acmemail-signature: sha512=<base64>`.
// Sign-up goes only through the OpenID Connect identity provider ("Continue
// with AcmeID"), with PKCE and a verified RS256 ID token. There is no
// unauthenticated way to create an account or to get a key for an existing one.
//
//   PORT=4030 ACMEID_URL=http://127.0.0.1:4000 ACMEMAIL_DATA=./acmemail.json node demo/services/acmemail/server.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import { httpError, readJson, send, serve } from '../http-util.mjs';

const PORT = Number(process.env.PORT || 4030);
const DATA = process.env.ACMEMAIL_DATA || null;
const PERMISSIONS = ['mail:send', 'mail:read'];
const EVENTS = ['message.delivered'];
const ACMEID_URL = process.env.ACMEID_URL || null;
const SELF = `http://127.0.0.1:${PORT}`;
const CLIENT_ID = 'acmemail';
const KEY_HEADER = 'x-acmemail-key';
const TERMS_VERSION = '2026-12';
const MAX_PENDING = 1000;
const pendingSignups = new Map();

let state = { accounts: {}, keys: {}, endpoints: {}, messages: {} };
if (DATA && fs.existsSync(DATA)) state = JSON.parse(fs.readFileSync(DATA, 'utf8'));

function save() {
  if (!DATA) return;
  fs.writeFileSync(`${DATA}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(`${DATA}.tmp`, DATA);
}

const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
const newSecret = (prefix) => `${prefix}_${crypto.randomBytes(24).toString('hex')}`;
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');

// Called only after the identity provider proved the e-mail. A proven sign-in
// for an existing account replaces its key ("regenerate key").
function accountFor(email, name) {
  const accountKey = newSecret('acmemail_acct');
  let account = Object.values(state.accounts).find((a) => a.email === email);
  if (account) {
    account.keyHash = hash(accountKey);
  } else {
    account = { id: newId('macct'), email, name: name || email, keyHash: hash(accountKey), createdAt: new Date().toISOString() };
    state.accounts[account.id] = account;
  }
  save();
  return { account_id: account.id, account_key: accountKey, email };
}

function presentedKey(req) {
  const value = req.headers[KEY_HEADER];
  return typeof value === 'string' && value ? value : null;
}

function requireAccount(req) {
  const key = presentedKey(req);
  const account = key && Object.values(state.accounts).find((a) => a.keyHash === hash(key));
  if (!account) throw httpError(401, 'unauthorized', `A valid account key is required in the ${KEY_HEADER} header.`);
  return account;
}

function requireKey(req, permission) {
  const presented = presentedKey(req);
  const key = presented && Object.values(state.keys).find((k) => k.hash === hash(presented));
  if (!key || key.revoked) throw httpError(401, 'invalid_key', `The API key in ${KEY_HEADER} is missing, unknown or revoked.`);
  if (!key.permissions.includes(permission)) throw httpError(403, 'insufficient_permission', `This key lacks the permission ${permission}.`);
  return key;
}

function requireText(body, field, max) {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw httpError(400, 'invalid_request', `"${field}" is required: a non-empty string of at most ${max} characters.`);
  }
  return value;
}

async function deliverWebhooks(message) {
  const endpoints = Object.values(state.endpoints).filter((e) => e.account === message.account && !e.deleted);
  for (const endpoint of endpoints) {
    const body = JSON.stringify({
      type: 'message.delivered',
      data: { message_id: message.id, to: message.to, reference: message.reference },
    });
    const signature = crypto.createHmac('sha512', endpoint.secret).update(body).digest('base64');
    try {
      const res = await fetch(endpoint.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-acmemail-signature': `sha512=${signature}` },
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
  let header;
  let claims;
  try {
    header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    throw httpError(502, 'invalid_id_token', 'The identity provider returned a malformed ID token.');
  }
  if (header?.alg !== 'RS256') throw httpError(502, 'invalid_id_token', 'Unexpected signing algorithm.');
  let keys;
  try {
    ({ keys } = await (await fetch(`${ACMEID_URL}/jwks.json`, { signal: AbortSignal.timeout(5000) })).json());
  } catch {
    throw httpError(502, 'identity_provider_unreachable', 'The identity provider does not publish its signing keys.');
  }
  const jwk = Array.isArray(keys) ? keys.find((k) => k.kid === header.kid) : null;
  if (!jwk) throw httpError(502, 'invalid_id_token', 'Unknown signing key.');
  let ok = false;
  try {
    ok = crypto.createVerify('RSA-SHA256').update(`${h}.${p}`)
      .verify(crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(sig, 'base64url'));
  } catch { /* an unusable key verifies nothing */ }
  if (!ok) throw httpError(502, 'invalid_id_token', 'The ID token signature does not verify.');
  if (claims.iss !== ACMEID_URL || claims.aud !== CLIENT_ID) throw httpError(502, 'invalid_id_token', 'Wrong issuer or audience.');
  if (claims.nonce !== nonce) throw httpError(502, 'invalid_id_token', 'Nonce mismatch.');
  if (!(claims.exp > Date.now() / 1000)) throw httpError(502, 'invalid_id_token', 'The ID token has expired.');
  if (typeof claims.email !== 'string' || !claims.email || claims.email_verified !== true) {
    throw httpError(502, 'invalid_id_token', 'No verified e-mail in the ID token.');
  }
  return claims;
}

const routes = {
  'GET /health': (req, res) => send(res, 200, { ok: true, service: 'acmemail' }),

  // "Continue with AcmeID": start of the sign-up. The terms must be accepted explicitly.
  'GET /signup/start': (req, res, url) => {
    if (!ACMEID_URL) throw httpError(501, 'signup_unavailable', 'This AcmeMail instance has no identity provider configured.');
    if (url.searchParams.get('accept_terms') !== 'true') {
      throw httpError(400, 'terms_not_accepted', `Signing up requires accept_terms=true (terms version ${TERMS_VERSION}).`);
    }
    for (const [key, pending] of pendingSignups) if (pending.expires < Date.now()) pendingSignups.delete(key);
    if (pendingSignups.size >= MAX_PENDING) throw httpError(429, 'too_many_signups', 'Too many sign-ups in progress. Try again in two minutes.');
    const signupState = crypto.randomBytes(16).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(16).toString('base64url');
    pendingSignups.set(signupState, { verifier, nonce, expires: Date.now() + 120_000 });
    const authorize = new URL(`${ACMEID_URL}/authorize`);
    authorize.search = new URLSearchParams({
      response_type: 'code', client_id: CLIENT_ID, redirect_uri: `${SELF}/signup/callback`, scope: 'openid email profile',
      state: signupState, nonce, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    res.writeHead(302, { location: authorize.toString() });
    res.end();
  },

  'GET /signup/callback': async (req, res, url) => {
    const signupState = url.searchParams.get('state');
    const pending = pendingSignups.get(signupState);
    pendingSignups.delete(signupState);
    if (!pending || pending.expires < Date.now()) throw httpError(400, 'invalid_state', 'Unknown or expired sign-up.');
    const code = url.searchParams.get('code');
    if (!code) throw httpError(400, 'invalid_request', 'No authorization code.');
    let tokenResponse;
    try {
      tokenResponse = await fetch(`${ACMEID_URL}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, client_id: CLIENT_ID,
          redirect_uri: `${SELF}/signup/callback`, code_verifier: pending.verifier,
        }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw httpError(502, 'identity_provider_unreachable', 'The identity provider does not answer.');
    }
    if (tokenResponse.status !== 200) throw httpError(502, 'identity_provider_error', `The identity provider refused the code (${tokenResponse.status}).`);
    let idToken;
    try { idToken = (await tokenResponse.json()).id_token; } catch { idToken = null; }
    const claims = await verifyIdToken(idToken, pending.nonce);
    console.log(`signup: ${claims.email} via ${claims.iss}`);
    send(res, 201, { ...accountFor(claims.email, claims.name), signed_up_with: claims.iss, terms_version: TERMS_VERSION });
  },

  'POST /v1/api-keys': async (req, res) => {
    const account = requireAccount(req);
    const { body } = await readJson(req);
    const permissions = body.permissions;
    if (!Array.isArray(permissions) || permissions.length === 0 || permissions.some((p) => !PERMISSIONS.includes(p))) {
      throw httpError(400, 'invalid_request', `"permissions" must be a non-empty list from: ${PERMISSIONS.join(', ')}.`);
    }
    const value = newSecret('acmemail_key');
    const key = { id: newId('mkey'), account: account.id, permissions: [...new Set(permissions)], hash: hash(value), revoked: false };
    state.keys[key.id] = key;
    save();
    send(res, 201, { id: key.id, key: value, permissions: key.permissions });
  },

  'POST /v1/webhook-endpoints': async (req, res) => {
    const account = requireAccount(req);
    const { body } = await readJson(req);
    let url;
    try { url = new URL(body.url); } catch { throw httpError(400, 'invalid_request', '"url" must be an absolute URL.'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw httpError(400, 'invalid_request', '"url" must be http or https.');
    const events = body.events === undefined ? EVENTS : body.events;
    if (!Array.isArray(events) || events.length === 0 || events.some((e) => !EVENTS.includes(e))) {
      throw httpError(400, 'invalid_request', `"events" must be a non-empty list from: ${EVENTS.join(', ')}.`);
    }
    const endpoint = { id: newId('mwe'), account: account.id, url: url.toString(), secret: newSecret('amsec'), deleted: false };
    state.endpoints[endpoint.id] = endpoint;
    save();
    send(res, 201, { id: endpoint.id, url: endpoint.url, signing_secret: endpoint.secret });
  },

  'POST /v1/messages': async (req, res) => {
    const key = requireKey(req, 'mail:send');
    const { body } = await readJson(req);
    const to = requireText(body, 'to', 254);
    if (!/^[^@\s]+@[^@\s]+$/.test(to)) throw httpError(400, 'invalid_request', '"to" must be an e-mail address.');
    const subject = requireText(body, 'subject', 200);
    requireText(body, 'text', 20000);
    if (body.reference !== undefined && (typeof body.reference !== 'string' || body.reference.length > 200)) {
      throw httpError(400, 'invalid_request', '"reference" must be a string of at most 200 characters.');
    }
    // The text itself is not kept: a demo provider has no reason to store mail bodies.
    const message = {
      id: newId('msg'), account: key.account, to, subject, reference: body.reference || '',
      status: 'delivered', createdAt: new Date().toISOString(),
    };
    state.messages[message.id] = message;
    save();
    console.log(`message ${message.id} accepted for ${message.reference || 'no reference'}`);
    send(res, 202, { id: message.id, status: 'accepted' });
    deliverWebhooks(message).catch(() => { /* reported per endpoint above */ });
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
  if (req.method === 'GET' && (m = /^\/v1\/messages\/([\w-]+)$/.exec(url.pathname))) {
    const key = requireKey(req, 'mail:read');
    const message = state.messages[m[1]];
    if (!message || message.account !== key.account) throw httpError(404, 'not_found', 'No such message.');
    return send(res, 200, { id: message.id, status: message.status, to: message.to, subject: message.subject, reference: message.reference });
  }
  throw httpError(404, 'not_found', `No route ${req.method} ${url.pathname}.`);
}

serve('AcmeMail', PORT, handler);
