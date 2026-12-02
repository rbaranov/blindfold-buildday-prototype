// Service recipe for ntfy.sh: a real third-party service on the internet, a
// notification service with accounts and access tokens (https://docs.ntfy.sh).
// Unlike AcmePay and AcmeMail it is not part of this repository, and nobody
// here controls it.
//
// Blindfold signs up through the service's own account API with a generated
// user name and password, keeps the password in the vault, mints an access
// token, and revokes exactly that token when asked.
import crypto from 'node:crypto';
import { BlindfoldError } from '../../src/errors.mjs';

const TOKEN_LABEL = 'blindfold';

async function call(ctx, method, path, { auth, body, headers } = {}) {
  let res;
  try {
    res = await fetch(ctx.baseUrl + path, {
      method,
      headers: {
        accept: 'application/json',
        ...(auth ? { authorization: auth } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new BlindfoldError('service_unreachable', `ntfy.sh does not answer at ${ctx.baseUrl}.`,
      'This service is on the internet: check the network connection and try again.');
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, json };
}

function fail(what, r) {
  // Provider error bodies are never passed through: they could echo a value.
  return new BlindfoldError('provider_error', `ntfy.sh refused to ${what} (HTTP ${r.status}).`,
    r.status === 429 ? 'ntfy.sh limits how many accounts one network address may create per day. Try again later or from another network.' : undefined);
}

// The owner's user name and password, for the account API only.
const basic = (ctx) => `Basic ${Buffer.from(`${ctx.accountId}:${ctx.accountKey}`).toString('base64')}`;

export default {
  service: 'ntfy',
  title: 'ntfy.sh, a notification service (a real service on the internet)',
  registration: 'Sign-up through the account API with a generated user name and password. Allowed only if the owner listed this service.',
  kinds: {
    api_token: {
      description: 'Access token for publishing notifications as the account. ntfy.sh tokens have no scopes of their own; the scope here is enforced by Blindfold.',
      maxScopes: ['publish'],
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
    const username = `blindfold-${crypto.randomBytes(6).toString('hex')}`;
    const password = crypto.randomBytes(24).toString('base64url');
    const made = await call(ctx, 'POST', '/v1/account', { body: { username, password } });
    if (made.status !== 200) throw fail('create the account', made);
    return { value: password, providerId: username, account: username, via: 'ntfy.sh account API (generated user name and password)' };
  },

  async provision(kind, params, ctx) {
    if (kind !== 'api_token') throw new BlindfoldError('unknown_kind', `ntfy.sh has no secret kind "${kind}".`);
    const r = await call(ctx, 'POST', '/v1/account/token', { auth: basic(ctx), body: { label: TOKEN_LABEL } });
    if (r.status !== 200 || typeof r.json?.token !== 'string') throw fail('create an access token', r);
    return { value: r.json.token, providerId: TOKEN_LABEL, scopes: params.scopes };
  },

  async revoke(entry, ctx) {
    if (!entry.value) return;
    const r = await call(ctx, 'DELETE', '/v1/account/token', { auth: basic(ctx), headers: { 'x-token': entry.value } });
    if (r.status !== 200 && r.status !== 404) throw fail('revoke the access token', r);
  },
};
