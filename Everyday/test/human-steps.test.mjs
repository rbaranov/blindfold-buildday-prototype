// Human-only steps: `preflight` tells the agent at the start of a task what
// only the owner can do, and `provision` refuses a scope behind such a step
// until the owner has marked it as done. Built like broker.test.mjs: the
// in-memory vault and a fake recipe.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Broker } from '../src/broker/broker.mjs';
import { fileHash } from '../src/broker/recipes.mjs';
import { scan } from '../src/leakscan.mjs';
import { isStepDone, markOwnerStep, ownerStepsFile, readOwnerSteps } from '../src/owner-steps.mjs';
import { tools } from '../src/tools.mjs';
import { MemoryVault } from '../src/vault/memory-vault.mjs';

const ACCOUNT = 'acct_key_000000000000000000000000';
const TOKEN = 'tok_value_111111111111111111111111';
const IDENTITY = 'idp_session_22222222222222222222';
const secrets = [ACCOUNT, TOKEN, IDENTITY].map((value, i) => ({ ref: `s${i}`, value }));

const STEP = {
  id: 'business-verification',
  title: 'Verify the business with FakePay',
  why: 'FakePay requires a verified business before refunds',
  requiredForScopes: ['refund'],
  how: 'Complete verification, then run: npm run owner-step -- done fakepay business-verification',
};

function setup({ policy = ['fakepay'], withIdentity = true, humanSteps = [STEP] } = {}) {
  const calls = [];
  const record = {};
  const recipe = {
    service: 'fakepay',
    title: 'FakePay',
    registration: 'through the identity provider',
    kinds: {
      api_token: { description: 'token', maxScopes: ['read', 'write', 'refund'], defaultName: 'api-token', role: 'credential' },
      webhook: { description: 'webhook', events: ['paid'], defaultName: 'webhook-secret', needs: 'target', role: 'signature' },
    },
    humanSteps,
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
  const broker = new Broker({ config, vault, audit, recipes: { fakepay: recipe }, logsDir: '.', ownerSteps: () => record });
  const ready = withIdentity
    ? vault.set('vault://identity/fakeid', { ref: 'vault://identity/fakeid', service: 'identity', kind: 'identity', value: IDENTITY })
    : Promise.resolve();
  const markDone = () => { record.fakepay = { [STEP.id]: new Date().toISOString() }; };
  return { broker, vault, audit, calls, ready, markDone };
}

test('preflight: a service with nothing for the owner is ready', async () => {
  const { broker, ready } = setup({ humanSteps: [] });
  await ready;
  const before = await broker.preflight({ services: ['fakepay'] });
  assert.equal(before.summary, 'ready');
  assert.equal(before.needs_owner_count, 0);
  assert.deepEqual(before.services[0].needs_owner, []);
  assert.deepEqual(before.services[0].can_do_now, [
    'register (through the identity provider)',
    'provision api_token with scopes read, write, refund',
    'provision webhook for target app',
  ]);
  await broker.register({ service: 'fakepay' });
  const after = await broker.preflight();
  assert.equal(after.services.length, 1, 'no "services" means every configured service');
  assert.equal(after.services[0].can_do_now[0], 'already registered');
});

test('preflight: a pending human step is listed once and disappears when the owner marks it done', async () => {
  const { broker, ready, markDone } = setup();
  await ready;
  const before = await broker.preflight({ services: ['fakepay'] });
  assert.match(before.summary, /^ask the owner once, now \(1 item\)$/);
  assert.deepEqual(before.services[0].needs_owner, [{
    id: STEP.id, title: STEP.title, why: STEP.why, how: STEP.how, blocks: 'api_token with scope refund',
  }]);
  assert.ok(before.services[0].can_do_now.includes('provision api_token with scopes read, write'), 'the rest is still offered');
  markDone();
  const after = await broker.preflight({ services: ['fakepay'] });
  assert.equal(after.summary, 'ready');
  assert.ok(after.services[0].can_do_now.includes('provision api_token with scopes read, write, refund'));
});

test('preflight: a service the owner did not list, and a missing identity', async () => {
  const notListed = setup({ policy: [], humanSteps: [] });
  await notListed.ready;
  const a = (await notListed.broker.preflight({ services: ['fakepay'] })).services[0];
  assert.deepEqual(a.needs_owner.map((n) => n.id), ['allow-registration']);
  assert.match(a.needs_owner[0].how, /policy\.register/);
  assert.deepEqual(a.can_do_now, [], 'nothing is promised while registration is blocked');

  const noIdentity = setup({ withIdentity: false });
  const b = await noIdentity.broker.preflight({ services: ['fakepay'] });
  assert.deepEqual(b.services[0].needs_owner.map((n) => n.id), ['connect-identity', STEP.id]);
  assert.equal(b.needs_owner_count, 2);
});

test('preflight: an unknown service is reported in the result, next to the known one', async () => {
  const { broker, ready } = setup({ humanSteps: [] });
  await ready;
  const result = await broker.preflight({ services: ['fakepay', 'nopay', 'constructor', '__proto__'] });
  assert.deepEqual(result.services.map((s) => Boolean(s.unknown)), [false, true, true, true]);
  assert.equal(result.services[1].needs_owner[0].id, 'no-recipe');
  assert.equal(result.needs_owner_count, 3);
  await assert.rejects(broker.preflight({ services: 'fakepay' }), { code: 'bad_input' });
  await assert.rejects(broker.preflight({ services: [] }), { code: 'bad_input' });
  await assert.rejects(broker.preflight({ services: [7] }), { code: 'bad_input' });
});

test('provision: a gated scope is refused with needs_owner before the step is done and reaches the recipe after', async () => {
  const { broker, calls, ready, markDone } = setup();
  await ready;
  await broker.register({ service: 'fakepay' });
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['write', 'refund'] }), (err) => {
    assert.equal(err.code, 'needs_owner');
    assert.match(err.message, /business-verification/);
    assert.equal(err.hint, STEP.how);
    return true;
  });
  assert.equal(calls.filter((c) => c[0] === 'provision').length, 0, 'the provider is not called');
  await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['admin'] }), { code: 'scope_not_allowed' });

  // Without explicit scopes the default leaves the gated scope out.
  const narrow = await broker.provision({ service: 'fakepay', kind: 'api_token', name: 'default-token' });
  assert.deepEqual(narrow.scopes, ['read', 'write']);

  markDone();
  const made = await broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['write', 'refund'] });
  assert.equal(made.ref, 'vault://fakepay/api-token');
  assert.deepEqual(calls.at(-1)[2].scopes, ['write', 'refund']);
});

test('an unreadable owner record refuses, it never counts as done', async () => {
  const { broker, ready } = setup();
  await ready;
  await broker.register({ service: 'fakepay' });
  for (const bad of [null, [], 'yes', { fakepay: true }, { fakepay: { [STEP.id]: true } }, { fakepay: { [STEP.id]: '' } }]) {
    broker.ownerSteps = () => bad;
    await assert.rejects(broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['refund'], name: 'r' }), { code: 'needs_owner' });
  }
});

test('no preflight result and no refusal contains a secret value', async () => {
  const { broker, audit, ready, markDone } = setup();
  await ready;
  const surfaces = [await broker.preflight()];
  await broker.register({ service: 'fakepay' });
  await broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['write'] });
  surfaces.push(await broker.preflight({ services: ['fakepay', 'nopay'] }));
  try {
    await broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['refund'], name: 'refunds' });
    assert.fail('expected needs_owner');
  } catch (err) {
    assert.equal(err.code, 'needs_owner');
    surfaces.push(err.toJSON());
  }
  markDone();
  surfaces.push(await broker.provision({ service: 'fakepay', kind: 'api_token', scopes: ['refund'], name: 'refunds' }));
  surfaces.push(await broker.preflight());
  assert.deepEqual(scan({ results: JSON.stringify(surfaces), audit: audit.lines.join('\n') }, secrets), []);
});

test('the preflight tool is listed first and runs the broker method', async () => {
  const { broker, ready } = setup();
  await ready;
  assert.equal(tools.length, 8);
  assert.equal(tools[0].name, 'preflight');
  assert.match((await tools[0].run(broker, {})).summary, /^ask the owner once, now/);
});

test('the owner\'s record survives a round trip in a temp folder', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-steps-'));
  try {
    assert.deepEqual(readOwnerSteps(home), {});
    const at = markOwnerStep(home, 'acmepay', 'business-verification');
    markOwnerStep(home, 'otherpay', 'card');
    const record = readOwnerSteps(home);
    assert.equal(record.acmepay['business-verification'], at);
    assert.ok(isStepDone(record, 'acmepay', 'business-verification'));
    assert.ok(isStepDone(record, 'otherpay', 'card'));
    assert.ok(!isStepDone(record, 'acmepay', 'card'));
    assert.ok(!isStepDone(record, 'constructor', 'name'));
    assert.throws(() => markOwnerStep(home, '../x', 'y'), { code: 'bad_input' });
    fs.writeFileSync(ownerStepsFile(home), 'not json');
    assert.throws(() => readOwnerSteps(home), { code: 'bad_owner_steps' });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the owner\'s command lists steps, marks a declared one and refuses an unknown one', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blindfold-cli-'));
  try {
    const module = fileURLToPath(new URL('../demo/recipes/acmepay.mjs', import.meta.url));
    const cli = fileURLToPath(new URL('../src/cli/owner-step.mjs', import.meta.url));
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ recipes: { acmepay: { module, sha256: fileHash(module) } } }));
    const env = { ...process.env, BLINDFOLD_HOME: home };
    const run = (...args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
    assert.match(execFileSync(process.execPath, [cli, 'list'], { env, encoding: 'utf8' }), /PENDING {2}acmepay business-verification/);
    assert.equal(run('done', 'acmepay', 'nope').status, 1);
    assert.equal(run('done', 'nopay', 'business-verification').status, 1);
    assert.equal(run().status, 2);
    assert.deepEqual(readOwnerSteps(home), {});
    const done = run('done', 'acmepay', 'business-verification');
    assert.equal(done.status, 0, done.stderr);
    assert.ok(isStepDone(readOwnerSteps(home), 'acmepay', 'business-verification'));
    assert.match(run('list').stdout, /^done \S+ {2}acmepay business-verification/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
