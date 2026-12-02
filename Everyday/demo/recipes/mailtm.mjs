// Service recipe for mail.tm: a real third-party service on the internet, a
// disposable mailbox with a public API (https://docs.mail.tm). Unlike AcmePay
// and AcmeMail it is not part of this repository, and nobody here controls it.
//
// It registers the way its API is meant to be used: Blindfold generates an
// address and a password, creates the mailbox, and keeps the password in the
// vault. The agent gets a reference; the application gets a stand-in for the
// bearer token and reads the mailbox through the gateway.
//
// mail.tm cannot revoke one token. `revoke` therefore deletes the mailbox,
// which ends every token for it.
import crypto from 'node:crypto';
import { BlindfoldError } from '../../src/errors.mjs';

async function call(ctx, method, path, { token, body } = {}) {
  let res;
  try {
    res = await fetch(ctx.baseUrl + path, {
      method,
      headers: {
        accept: 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(40000),
    });
  } catch {
    throw new BlindfoldError('service_unreachable', `mail.tm does not answer at ${ctx.baseUrl}.`,
      'This service is on the internet: check the network connection and try again.');
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, json };
}

function fail(what, r) {
  // Provider error bodies are never passed through: they could echo a value.
  return new BlindfoldError('provider_error', `mail.tm refused to ${what} (HTTP ${r.status}).`,
    r.status === 429 ? 'mail.tm limits the request rate. Wait a minute and try again.' : undefined);
}

async function login(ctx) {
  const r = await call(ctx, 'POST', '/token', { body: { address: ctx.accountId, password: ctx.accountKey } });
  if (r.status !== 200 || typeof r.json?.token !== 'string') throw fail('sign in to the mailbox', r);
  return r.json;
}

export default {
  service: 'mailtm',
  title: 'mail.tm, a disposable mailbox (a real service on the internet)',
  registration: 'Sign-up through the public API with a generated address and password. Allowed only if the owner listed this service.',
  kinds: {
    api_token: {
      description: 'Bearer token for reading the mailbox. Revoking it deletes the mailbox: mail.tm cannot revoke one token.',
      maxScopes: ['mailbox:read'],
      defaultName: 'api-token',
      role: 'credential',
      extract(headers) {
        const match = /^Bearer\s+(\S+)$/.exec(headers.authorization || '');
        return match ? match[1] : null;
      },
      inject(headers, value) { headers.authorization = `Bearer ${value}`; },
    },
  },

  async register(ctx) {
    const domains = await call(ctx, 'GET', '/domains');
    const list = Array.isArray(domains.json) ? domains.json : domains.json?.['hydra:member'];
    const domain = Array.isArray(list) ? list.find((d) => d?.isActive && typeof d.domain === 'string') : null;
    if (domains.status !== 200 || !domain) throw fail('list its mail domains', domains);
    const address = `blindfold-${crypto.randomBytes(6).toString('hex')}@${domain.domain}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const made = await call(ctx, 'POST', '/accounts', { body: { address, password } });
    if (made.status !== 201) throw fail('create the mailbox', made);
    return { value: password, providerId: address, account: address, via: 'mail.tm public API (generated address and password)' };
  },

  async provision(kind, params, ctx) {
    if (kind !== 'api_token') throw new BlindfoldError('unknown_kind', `mail.tm has no secret kind "${kind}".`);
    const session = await login(ctx);
    return { value: session.token, providerId: session.id, scopes: params.scopes };
  },

  async revoke(entry, ctx) {
    const session = await login(ctx);
    const r = await call(ctx, 'DELETE', `/accounts/${encodeURIComponent(entry.providerId || session.id)}`, { token: session.token });
    if (r.status !== 204 && r.status !== 404) throw fail('delete the mailbox', r);
  },
};
