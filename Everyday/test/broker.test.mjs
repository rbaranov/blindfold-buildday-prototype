// The broker against the in-memory vault and a fake recipe: this proves that
// the core depends only on the vault and recipe interfaces.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Broker } from '../src/broker/broker.mjs';
import { scan } from '../src/leakscan.mjs';
import { MemoryVault } from '../src/vault/memory-vault.mjs';

const ACCOUNT = 'acct_key_000000000000000000000000';
const TOKEN = 'tok_value_111111111111111111111111';
const IDENTITY = 'idp_session_22222222222222222222';

function setup({ policy = ['fakepay'], withIdentity = true } = {}) {
  const calls = [];
  const recipe = {
    service: 'fakepay',
    title: 'FakePay',
    registration: 'through the identity provider',
    kinds: {
      api_token: { description: 'token', maxScopes: ['read', 'write'], defaultName: 'api-token', role: 'credential' },
      webhook: { description: 'webhook', events: ['paid'], defaultName: 'webhook-secret', needs: 'target', role: 'signature' },
    },
    async register(ctx) { calls.push(['register', ctx.identity]); return { value: ACCOUNT, providerId: 'acct_1', via: 'FakeID', termsAccepted: '1', account: 'o@example.test' }; },
    async provision(kind, params, ctx) { calls.push(['provision', kind, params, ctx.accountKey]); return { value: TOKEN, providerId: 'key_1', scopes: params.scopes, url: params.url }; },
    async revoke(entry) { calls.push(['revoke', entry.providerId]); },
  };
  const config = {
    services: { fakepay: { baseUrl: 'http://127.0.0.1:1' } },
    policy: { register: policy },
    identity: { ref: 'vault://identity/fakeid' },
    targets: { app: { type: 'process', mode: 'direct', command: 'node', args: [], port: 1, webhookPath: '/hook', acceptsEnv: ['APP_TOKEN'] } },
  };
  const vault = new MemoryVault();
  const audit = { lines: [], record(...args) { this.lines.push(JSON.stringify(args)); } };
  const broker = new Broker({ config, vault, audit, recipes: { fakepay: recipe }, logsDir: '.' });
  const ready = withIdentity
    ? vault.set('vault://identity/fakeid', { ref: 'vault://identity/fakeid', service: 'identity', kind: 'identity', value: IDENTITY })
    : Promise.resolve();
  return { broker, vault, audit, calls, ready };
}

const secrets = [ACCOUNT, TOKEN, IDENTITY].map((value, i) => ({ ref: `s${i}`, value }));

test('register, provision and revoke return references and never a value', async () => {
  const { broker, audit, calls, ready } = setup();
  await ready;
  const results = [
    broker.describeService({ service: 'fakepay' }),
    await broker.register({ service: 'fakepay' }),
    await broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['write'] }),
    await broker.provision({ service: 'fakepay', kind: 'webhook', target: 'app' }),
    await broker.listSecrets(),
    await broker.revoke({ ref: 'vault://fakepay/api-token' }),
    await broker.listSecrets(),
  ];
  assert.equal(results[1].ref, 'vault://fakepay/account');
  assert.equal(results[2].ref, 'vault://fakepay/api-token');
  assert.equal(results[3].delivers_events_to, 'http://127.0.0.1:1/hook');
  assert.equal(results[5].status, 'revoked');
  assert.deepEqual(scan({ results: JSON.stringify(results), audit: audit.lines.join('\n') }, secrets), []);
  assert.deepEqual(calls[0], ['register', IDENTITY]);
  assert.equal(calls[1][3], ACCOUNT, 'the recipe mints tokens with the account key from the vault');
});

test('registration is refused for a service that is not on the owner\'s list', async () => {
  const { broker, ready } = setup({ policy: [] });
  await ready;
  await assert.rejects(broker.register({ service: 'fakepay' }), { code: 'not_allowed' });
});

test('registration needs a connected identity', async () => {
  const { broker } = setup({ withIdentity: false });
  await assert.rejects(broker.register({ service: 'fakepay' }), { code: 'no_identity' });
});

test('scopes are capped by the recipe', async () => {
  const { broker, ready } = setup();
  await ready;
  await broker.register({ service: 'fakepay' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['admin'] }), { code: 'scope_not_allowed' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token', scopes: [] }), { code: 'bad_input' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token', scopes: 'write' }), { code: 'bad_input' });
});

test('bad input gets a coded error, not a crash', async () => {
  const { broker, ready } = setup();
  await ready;
  assert.throws(() => broker.describeService({ service: 'nope' }), { code: 'unknown_service' });
  assert.throws(() => broker.describeService({}), { code: 'bad_input' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token' }), { code: 'not_registered' });
  await broker.register({ service: 'fakepay' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'password' }), { code: 'unknown_kind' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'webhook', target: 'nope' }), { code: 'unknown_target' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token', name: 'account' }), { code: 'bad_input' });
  await broker.provision({ service: 'fakepay', kind: 'api_token' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token' }), { code: 'already_exists' });
  await assert.rejects(broker.revoke({ ref: 'not-a-ref' }), { code: 'bad_reference' });
  await assert.rejects(broker.revoke({ ref: 'vault://fakepay/missing' }), { code: 'unknown_reference' });
});

test('account keys and identities never leave; targets accept only declared variables', async () => {
  const { broker, ready } = setup();
  await ready;
  await broker.register({ service: 'fakepay' });
  await broker.provision({ service: 'fakepay', kind: 'api_token' });
  await assert.rejects(broker.deliver({ target: 'app', env: { APP_TOKEN: 'vault://fakepay/account' } }), { code: 'not_deliverable' });
  await assert.rejects(broker.deliver({ target: 'app', env: { APP_TOKEN: 'vault://identity/fakeid' } }), { code: 'not_deliverable' });
  await assert.rejects(broker.deliver({ target: 'app', env: { PATH: 'vault://fakepay/api-token' } }), { code: 'variable_not_accepted' });
  await assert.rejects(broker.deliver({ target: 'app', env: {} }), { code: 'bad_input' });
  await assert.rejects(broker.deliver({ target: 'nope', env: { APP_TOKEN: 'vault://fakepay/api-token' } }), { code: 'unknown_target' });
  await assert.rejects(broker.revoke({ ref: 'vault://fakepay/account' }), { code: 'not_revocable' });
  await broker.revoke({ ref: 'vault://fakepay/api-token' });
  await assert.rejects(broker.deliver({ target: 'app', env: { APP_TOKEN: 'vault://fakepay/api-token' } }), { code: 'revoked' });
});

test('a recipe file that changed since the owner approved it is refused', async () => {
  const { fileHash, loadRecipes } = await import('../src/broker/recipes.mjs');
  const { fileURLToPath } = await import('node:url');
  const module = fileURLToPath(new URL('../demo/recipes/acmepay.mjs', import.meta.url));
  const loaded = await loadRecipes({ recipes: { acmepay: { module, sha256: fileHash(module) } } });
  assert.equal(loaded.acmepay.service, 'acmepay');
  await assert.rejects(loadRecipes({ recipes: { acmepay: { module, sha256: '0'.repeat(64) } } }), { code: 'recipe_changed' });
  await assert.rejects(loadRecipes({ recipes: { acmepay: { module: `${module}.missing`, sha256: 'x' } } }), { code: 'recipe_missing' });
});

test('a refused delivery leaves the stand-ins of a running target untouched', async () => {
  const { broker, vault, ready } = setup();
  await ready;
  const revoked = [];
  broker.gateway = {
    revokeTarget: (name) => revoked.push(name),
    grantToken: () => 'stand-in', grantWebhook: () => 'stand-in', outUrl: () => 'http://127.0.0.1:1/out', inUrl: () => 'http://127.0.0.1:1/in',
  };
  broker.config.targets.app.mode = 'proxy';
  await broker.register({ service: 'fakepay' });
  await broker.provision({ service: 'fakepay', kind: 'api_token' });
  await assert.rejects(broker.deliver({ target: 'app', env: { APP_TOKEN: 'vault://fakepay/account' } }), { code: 'not_deliverable' });
  await assert.rejects(broker.deliver({ target: 'app', env: { APP_TOKEN: 'vault://fakepay/api-token', OTHER: 'vault://fakepay/api-token' } }), { code: 'variable_not_accepted' });
  await assert.rejects(broker.deliver({ target: 'app', env: { APP_TOKEN: 'vault://fakepay/missing' } }), { code: 'unknown_reference' });
  assert.deepEqual(revoked, [], 'nothing may be revoked before the whole request is valid');
  assert.ok((await vault.get('vault://fakepay/api-token')).value);
});
