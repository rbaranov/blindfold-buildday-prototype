// Service recipe for AcmePay, the demo's local payment provider.
// A recipe is everything Blindfold knows about one provider.
// A recipe says which secret kinds exist, the widest scopes the agent may ask
// for, and how to register, mint and revoke. Adding a provider means adding a
// file like this one; the broker does not change.
import crypto from 'node:crypto';
import { BlindfoldError } from '../../src/errors.mjs';

const SIGNATURE_HEADER = 'acmepay-signature';
const TOLERANCE_SECONDS = 300;

async function call(ctx, method, path, { token, body } = {}) {
  let res;
  try {
    res = await fetch(ctx.baseUrl + path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
  } catch {
    throw new BlindfoldError('service_unreachable', `AcmePay does not answer at ${ctx.baseUrl}.`,
      'Start the local services with `npm run services` and try again.');
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, json, headers: res.headers };
}

function fail(what, r) {
  // Provider error bodies are never passed through: they could echo a value.
  return new BlindfoldError('provider_error', `AcmePay refused to ${what} (HTTP ${r.status}${r.json?.error ? `, ${r.json.error}` : ''}).`);
}

export default {
  service: 'acmepay',
  title: 'AcmePay, a payment provider',
  registration: 'Sign-up through the identity provider (OpenID Connect). Allowed only if the owner listed this service.',
  kinds: {
    api_token: {
      description: 'API token for creating and reading payments, and for refunds once the business is verified.',
      maxScopes: ['payments:read', 'payments:write', 'refunds:write'],
      defaultName: 'api-token',
      // How the gateway puts the real credential on an outbound request.
      role: 'credential',
      inject(headers, value) { headers.authorization = `Bearer ${value}`; },
    },
    webhook: {
      description: 'Webhook endpoint for a declared delivery target; the secret signs every event.',
      events: ['payment.succeeded'],
      defaultName: 'webhook-secret',
      needs: 'target',
      // How the gateway checks the provider's signature and signs again for the application.
      role: 'signature',
      verify(headers, raw, secret) {
        const parts = Object.fromEntries(String(headers[SIGNATURE_HEADER] || '').split(',').map((p) => p.split('=')));
        const t = Number(parts.t);
        if (!Number.isFinite(t) || !parts.v1 || Math.abs(Date.now() / 1000 - t) > TOLERANCE_SECONDS) return false;
        const expected = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest();
        const given = Buffer.from(parts.v1, 'hex');
        return given.length === expected.length && crypto.timingSafeEqual(given, expected);
      },
      sign(raw, secret) {
        const t = Math.floor(Date.now() / 1000);
        const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
        return { [SIGNATURE_HEADER]: `t=${t},v1=${v1}` };
      },
    },
  },

  // Steps only a person can do. Blindfold does not do them and does not get
  // around them: `preflight` reports them at the start of a task, and the
  // owner marks each as done with `npm run owner-step`.
  humanSteps: [{
    id: 'business-verification',
    title: 'Verify the business with AcmePay (identity documents)',
    why: 'AcmePay requires a verified business before refunds; only a person can pass identity verification',
    requiredForScopes: ['refunds:write'],
    how: 'Open the AcmePay dashboard, complete verification, then run: npm run owner-step -- done acmepay business-verification',
  }],

  /**
   * Sign up through the identity provider, the way a person clicks
   * "Continue with ...". The owner's identity session is sent only to the
   * identity provider the owner configured, and the account key only comes
   * back from the service itself: both redirects are checked.
   */
  async register(ctx) {
    const start = await call(ctx, 'GET', '/signup/start?accept_terms=true');
    if (start.status !== 302) throw fail('start the sign-up', start);
    const authorizeUrl = new URL(start.headers.get('location'));
    if (authorizeUrl.origin !== new URL(ctx.identityProvider).origin) {
      throw new BlindfoldError('untrusted_redirect', 'AcmePay redirected the sign-up to an identity provider the owner did not configure.');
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
    const callbackUrl = new URL(auth.headers.get('location'));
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
    if (kind === 'api_token') {
      const r = await call(ctx, 'POST', '/v1/api-keys', { token: ctx.accountKey, body: { scopes: params.scopes } });
      if (r.status === 403 && r.json?.error === 'verification_required') {
        // The step is marked as done in the owner's record, but the provider disagrees.
        throw new BlindfoldError('needs_owner', 'AcmePay answers that the business is not verified yet, so it will not grant this scope.',
          this.humanSteps[0].how);
      }
      if (r.status !== 201) throw fail('create an API token', r);
      return { value: r.json.token, providerId: r.json.id, scopes: r.json.scopes };
    }
    if (kind === 'webhook') {
      const r = await call(ctx, 'POST', '/v1/webhook-endpoints', {
        token: ctx.accountKey,
        body: { url: params.url, events: this.kinds.webhook.events },
      });
      if (r.status !== 201) throw fail('create a webhook endpoint', r);
      return { value: r.json.secret, providerId: r.json.id, url: params.url };
    }
    throw new BlindfoldError('unknown_kind', `AcmePay has no secret kind "${kind}".`);
  },

  async revoke(entry, ctx) {
    const path = entry.kind === 'api_token'
      ? `/v1/api-keys/${encodeURIComponent(entry.providerId)}`
      : `/v1/webhook-endpoints/${encodeURIComponent(entry.providerId)}`;
    const r = await call(ctx, 'DELETE', path, { token: ctx.accountKey });
    if (r.status !== 200 && r.status !== 404) throw fail('revoke', r);
  },
};
