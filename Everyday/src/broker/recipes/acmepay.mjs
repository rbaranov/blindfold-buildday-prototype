// Service recipe: everything Blindfold knows about one provider.
// A recipe says which secret kinds exist, the widest scopes the agent may ask
// for, and how to register, mint and revoke. Adding a provider means adding a
// file like this one; the broker does not change.
import { BlindfoldError } from '../../errors.mjs';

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
      description: 'API token for creating and reading payments.',
      maxScopes: ['payments:read', 'payments:write'],
      defaultName: 'api-token',
    },
    webhook: {
      description: 'Webhook endpoint for a declared delivery target; the secret signs every event.',
      events: ['payment.succeeded'],
      defaultName: 'webhook-secret',
      needs: 'target',
    },
  },

  /** Bootstrap used by `setup` when registration through the identity provider is not available. */
  async createAccountDirect(ctx, owner) {
    const r = await call(ctx, 'POST', '/v1/accounts', { body: { email: owner.email, name: owner.name } });
    if (r.status !== 201) throw fail('create an account', r);
    return { value: r.json.account_key, providerId: r.json.account_id };
  },

  async provision(kind, params, ctx) {
    if (kind === 'api_token') {
      const r = await call(ctx, 'POST', '/v1/api-keys', { token: ctx.accountKey, body: { scopes: params.scopes } });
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
