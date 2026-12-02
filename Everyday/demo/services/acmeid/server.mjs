#!/usr/bin/env node
// AcmeID: a local identity provider for the demo ("Continue with AcmeID").
// It implements the OpenID Connect authorization code flow with PKCE:
// discovery, /authorize, /token, RS256-signed ID tokens and a JWKS endpoint.
//
// Two things stand in for a browser, and both are explicit:
//  - the owner's signed-in session is a bearer credential (a real provider
//    keeps it in a browser cookie);
//  - consent is given once, per client, when the identity is created (a real
//    provider shows a consent screen).
//
//   PORT=4000 ACMEID_DATA=./acmeid.json ACMEID_CLIENTS='[{"client_id":"acmepay","redirect_uri":"http://127.0.0.1:4010/signup/callback"}]' node demo/services/acmeid/server.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import { bearer, httpError, readBody, readJson, send, serve } from '../http-util.mjs';

const PORT = Number(process.env.PORT || 4000);
const ISSUER = `http://127.0.0.1:${PORT}`;
const DATA = process.env.ACMEID_DATA || null;
let CLIENTS = [];
try {
  CLIENTS = JSON.parse(process.env.ACMEID_CLIENTS || '[]');
} catch {
  console.error('AcmeID: ACMEID_CLIENTS must be a JSON list of {client_id, redirect_uri}.');
  process.exit(1);
}

let state = { users: {}, sessions: {}, signingKey: null };
if (DATA && fs.existsSync(DATA)) state = JSON.parse(fs.readFileSync(DATA, 'utf8'));
if (!state.signingKey) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  state.signingKey = { kid: crypto.randomBytes(6).toString('hex'), pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}
const save = () => {
  if (!DATA) return;
  fs.writeFileSync(`${DATA}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(`${DATA}.tmp`, DATA);
};
save();

const privateKey = crypto.createPrivateKey(state.signingKey.pem);
const jwk = { ...crypto.createPublicKey(privateKey).export({ format: 'jwk' }), kid: state.signingKey.kid, use: 'sig', alg: 'RS256' };
const codes = new Map();
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const b64url = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

function signIdToken(claims) {
  const data = `${b64url({ alg: 'RS256', typ: 'JWT', kid: state.signingKey.kid })}.${b64url(claims)}`;
  const signature = crypto.createSign('RSA-SHA256').update(data).sign(privateKey).toString('base64url');
  return `${data}.${signature}`;
}

function clientFor(clientId, redirectUri) {
  const client = CLIENTS.find((c) => c.client_id === clientId);
  if (!client) throw httpError(400, 'invalid_client', 'Unknown client_id.');
  if (client.redirect_uri !== redirectUri) throw httpError(400, 'invalid_redirect_uri', 'redirect_uri is not registered for this client.');
  return client;
}

const routes = {
  'GET /health': (req, res) => send(res, 200, { ok: true, service: 'acmeid' }),

  'GET /.well-known/openid-configuration': (req, res) => send(res, 200, {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    jwks_uri: `${ISSUER}/jwks.json`,
    response_types_supported: ['code'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['openid', 'email', 'profile'],
  }),

  'GET /jwks.json': (req, res) => send(res, 200, { keys: [jwk] }),

  // The owner signs in once. `consent` lists the clients that may receive this identity.
  'POST /v1/identities': async (req, res) => {
    const { body } = await readJson(req);
    if (typeof body.email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(body.email)) {
      throw httpError(400, 'invalid_request', '"email" is required.');
    }
    const consent = Array.isArray(body.consent) ? body.consent.filter((c) => typeof c === 'string') : [];
    // This endpoint stands in for the owner's first sign-in. It creates an
    // identity once; nobody can mint another session for an existing one.
    if (Object.values(state.users).some((u) => u.email === body.email)) {
      throw httpError(409, 'identity_exists', 'This identity already exists.');
    }
    const user = { sub: `user_${crypto.randomBytes(6).toString('hex')}`, email: body.email, name: body.name || body.email, consent };
    state.users[user.sub] = user;
    const session = `acmeid_sess_${crypto.randomBytes(24).toString('hex')}`;
    state.sessions[hash(session)] = user.sub;
    save();
    send(res, 201, { sub: user.sub, email: user.email, session, consent });
  },

  'GET /authorize': (req, res, url) => {
    const q = url.searchParams;
    if (q.get('response_type') !== 'code') throw httpError(400, 'unsupported_response_type', 'Only response_type=code is supported.');
    const client = clientFor(q.get('client_id'), q.get('redirect_uri'));
    if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) {
      throw httpError(400, 'invalid_request', 'PKCE with code_challenge_method=S256 is required.');
    }
    if (!(q.get('scope') || '').split(' ').includes('openid')) throw httpError(400, 'invalid_scope', 'The scope must include "openid".');
    const session = bearer(req);
    const sub = session && state.sessions[hash(session)];
    const user = sub && state.users[sub];
    if (!user) throw httpError(401, 'login_required', 'No signed-in session.');
    if (!user.consent.includes(client.client_id)) {
      throw httpError(403, 'consent_required', `The owner has not consented to share this identity with "${client.client_id}".`);
    }
    const code = crypto.randomBytes(24).toString('base64url');
    codes.set(code, {
      sub, clientId: client.client_id, redirectUri: client.redirect_uri,
      challenge: q.get('code_challenge'), nonce: q.get('nonce'), expires: Date.now() + 60_000,
    });
    const back = new URL(client.redirect_uri);
    back.searchParams.set('code', code);
    if (q.get('state')) back.searchParams.set('state', q.get('state'));
    console.log(`authorize: ${user.email} -> ${client.client_id}`);
    res.writeHead(302, { location: back.toString() });
    res.end();
  },

  'POST /token': async (req, res) => {
    const form = new URLSearchParams(await readBody(req));
    if (form.get('grant_type') !== 'authorization_code') throw httpError(400, 'unsupported_grant_type', 'Only authorization_code is supported.');
    const grant = codes.get(form.get('code'));
    codes.delete(form.get('code')); // single use
    if (!grant || grant.expires < Date.now()) throw httpError(400, 'invalid_grant', 'The code is unknown, used or expired.');
    if (grant.clientId !== form.get('client_id') || grant.redirectUri !== form.get('redirect_uri')) {
      throw httpError(400, 'invalid_grant', 'client_id or redirect_uri does not match the code.');
    }
    const challenge = crypto.createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
    if (challenge !== grant.challenge) throw httpError(400, 'invalid_grant', 'PKCE verification failed.');
    const user = state.users[grant.sub];
    const now = Math.floor(Date.now() / 1000);
    const idToken = signIdToken({
      iss: ISSUER, sub: user.sub, aud: grant.clientId, iat: now, exp: now + 300,
      email: user.email, email_verified: true, name: user.name, ...(grant.nonce ? { nonce: grant.nonce } : {}),
    });
    send(res, 200, { token_type: 'Bearer', expires_in: 300, id_token: idToken }, { 'cache-control': 'no-store' });
  },
};

serve('AcmeID', PORT, async (req, res, url) => {
  const route = routes[`${req.method} ${url.pathname}`];
  if (!route) throw httpError(404, 'not_found', `No route ${req.method} ${url.pathname}.`);
  return route(req, res, url);
});
