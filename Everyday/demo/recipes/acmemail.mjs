// Service recipe for AcmeMail, the demo's local transactional e-mail provider.
// It is shaped differently from AcmePay on purpose: the API key travels in the
// header `x-acmemail-key` (not `Authorization: Bearer`), and webhooks are signed
// with HMAC-SHA512 over the raw body, base64, without a timestamp. Everything
// Blindfold needs to know about that lives in this file; the broker and the
// gateway do not change.
import crypto from 'node:crypto';
import { BlindfoldError } from '../../src/errors.mjs';

const KEY_HEADER = 'x-acmemail-key';
const SIGNATURE_HEADER = 'x-acmemail-signature';
const SIGNATURE_PREFIX = 'sha512=';

async function call(ctx, method, path, { key, body } = {}) {
  let res;
  try {
    res = await fetch(ctx.baseUrl + path, {
      method,
      headers: {
        ...(key ? { [KEY_HEADER]: key } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
  } catch {
    throw new BlindfoldError('service_unreachable', `AcmeMail does not answer at ${ctx.baseUrl}.`,
      'Start the local services with `npm run services` and try again.');
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, json, headers: res.headers };
}

function fail(what, r) {
  // Provider error bodies are never passed through: they could echo a value.
  return new BlindfoldError('provider_error', `AcmeMail refused to ${what} (HTTP ${r.status}${r.json?.error ? `, ${r.json.error}` : ''}).`);
}

function location(res, what) {
  try {
    return new URL(res.headers.get('location'));
  } catch {
    throw new BlindfoldError('untrusted_redirect', `${what} answered with a redirect that has no usable address.`);
  }
}

function signature(raw, secret) {
  return crypto.createHmac('sha512', secret).update(raw).digest();
}

export default {
  service: 'acmemail',
  title: 'AcmeMail, a transactional e-mail provider',
  registration: 'Sign-up through the identity provider (OpenID Connect). Allowed only if the owner listed this service.',
  kinds: {
    api_key: {
      description: 'API key for sending transactional e-mail and reading message status.',
      maxScopes: ['mail:send', 'mail:read'],
      defaultName: 'api-key',
      role: 'credential',
      // Where the application presents its credential, and where the gateway puts the real one.
      extract(headers) {
        const value = headers[KEY_HEADER];
        return typeof value === 'string' && value ? value : null;
      },
      inject(headers, value) { headers[KEY_HEADER] = value; },
    },
    webhook: {
      description: 'Webhook endpoint for a declared delivery target; the secret signs every event.',
      events: ['message.delivered'],
      defaultName: 'webhook-secret',
      needs: 'target',
      role: 'signature',
      verify(headers, raw, secret) {
        const header = headers[SIGNATURE_HEADER];
        if (typeof header !== 'string' || !header.startsWith(SIGNATURE_PREFIX) || !secret) return false;
        const given = Buffer.from(header.slice(SIGNATURE_PREFIX.length), 'base64');
        const expected = signature(raw, secret);
        return given.length === expected.length && crypto.timingSafeEqual(given, expected);
      },
      sign(raw, secret) {
        return { [SIGNATURE_HEADER]: `${SIGNATURE_PREFIX}${signature(raw, secret).toString('base64')}` };
      },
    },
  },

  /**
   * Sign up through the identity provider. The owner's identity session is sent
   * only to the identity provider the owner configured, and the account key
   * only comes back from the service itself: both redirects are checked.
   */
  async register(ctx) {
    const start = await call(ctx, 'GET', '/signup/start?accept_terms=true');
    if (start.status !== 302) throw fail('start the sign-up', start);
    const authorizeUrl = location(start, 'AcmeMail');
    if (authorizeUrl.origin !== new URL(ctx.identityProvider).origin) {
      throw new BlindfoldError('untrusted_redirect', 'AcmeMail redirected the sign-up to an identity provider the owner did not configure.');
    }
    let auth;
    try {
      auth = await fetch(authorizeUrl, { headers: { authorization: `Bearer ${ctx.identity}` }, redirect: 'manual' });
    } catch {
      throw new BlindfoldError('service_unreachable', `The identity provider does not answer at ${ctx.identityProvider}.`,
        'Start the local services with `npm run services` and try again.');
    }
    if (auth.status !== 302) {
      let code = '';
      try { code = (await auth.json()).error; } catch { /* no body */ }
      throw new BlindfoldError('identity_refused', `The identity provider refused the sign-in (HTTP ${auth.status}${code ? `, ${code}` : ''}).`,
        'The owner connects an identity and gives consent with `npm run setup`.');
    }
    const callbackUrl = location(auth, 'The identity provider');
    if (callbackUrl.origin !== new URL(ctx.baseUrl).origin) {
      throw new BlindfoldError('untrusted_redirect', 'The identity provider redirected the sign-up to an unexpected address.');
    }
    const done = await call(ctx, 'GET', callbackUrl.pathname + callbackUrl.search);
    if (done.status !== 201) throw fail('finish the sign-up', done);
    return {
      value: done.json.account_key, providerId: done.json.account_id, account: done.json.email,
      via: 'AcmeID (OpenID Connect)', termsAccepted: done.json.terms_version,
    };
  },

  async provision(kind, params, ctx) {
    if (kind === 'api_key') {
      const r = await call(ctx, 'POST', '/v1/api-keys', { key: ctx.accountKey, body: { permissions: params.scopes } });
      if (r.status !== 201) throw fail('create an API key', r);
      return { value: r.json.key, providerId: r.json.id, scopes: r.json.permissions };
    }
    if (kind === 'webhook') {
      const r = await call(ctx, 'POST', '/v1/webhook-endpoints', {
        key: ctx.accountKey,
        body: { url: params.url, events: this.kinds.webhook.events },
      });
      if (r.status !== 201) throw fail('create a webhook endpoint', r);
      return { value: r.json.signing_secret, providerId: r.json.id, url: params.url };
    }
    throw new BlindfoldError('unknown_kind', `AcmeMail has no secret kind "${kind}".`);
  },

  async revoke(entry, ctx) {
    const path = entry.kind === 'api_key'
      ? `/v1/api-keys/${encodeURIComponent(entry.providerId)}`
      : `/v1/webhook-endpoints/${encodeURIComponent(entry.providerId)}`;
    const r = await call(ctx, 'DELETE', path, { key: ctx.accountKey });
    if (r.status !== 200 && r.status !== 404) throw fail('revoke', r);
  },
};
