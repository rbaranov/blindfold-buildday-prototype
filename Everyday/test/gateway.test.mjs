// The gateway lets an application use a secret without holding it.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Gateway } from '../src/broker/gateway.mjs';
import acmepay from '../demo/recipes/acmepay.mjs';
import { MemoryVault } from '../src/vault/memory-vault.mjs';

const REAL_TOKEN = 'acmepay_tok_real_0000000000000000';
const REAL_SECRET = 'whsec_real_1111111111111111111111';

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      handler(req, res, body);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function setup() {
  const seen = { provider: [], app: [] };
  const provider = await listen((req, res, body) => {
    seen.provider.push({ auth: req.headers.authorization, url: req.url, body });
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'pay_1', echo: req.headers.authorization })); // a provider that echoes the credential
  });
  const app = await listen((req, res, body) => {
    seen.app.push({ signature: req.headers['acmepay-signature'], body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"received":true}');
  });
  const vault = new MemoryVault();
  await vault.set('vault://acmepay/api-token', { kind: 'api_token', service: 'acmepay', value: REAL_TOKEN });
  await vault.set('vault://acmepay/webhook-secret', { kind: 'webhook', service: 'acmepay', value: REAL_SECRET });
  const config = { services: { acmepay: { baseUrl: `http://127.0.0.1:${provider.address().port}` } } };
  const gateway = await new Gateway({ port: 0, config, vault, recipes: { acmepay } }).start();
  const close = async () => { await gateway.close(); provider.close(); app.close(); };
  return { gateway, vault, seen, close, appUrl: `http://127.0.0.1:${app.address().port}/hook` };
}

test('outbound: the stand-in is swapped for the real token, which never reaches the application', async () => {
  const { gateway, seen, close } = await setup();
  const standIn = gateway.grantToken('vault://acmepay/api-token', 'acmepay', 'shop');
  assert.ok(!standIn.includes(REAL_TOKEN));
  const res = await fetch(`${gateway.outUrl('acmepay')}/v1/payments?x=1`, {
    method: 'POST', headers: { authorization: `Bearer ${standIn}`, 'content-type': 'application/json' }, body: '{"amount":5}',
  });
  const text = await res.text();
  assert.equal(res.status, 201);
  assert.equal(seen.provider[0].auth, `Bearer ${REAL_TOKEN}`);
  assert.equal(seen.provider[0].url, '/v1/payments?x=1');
  assert.equal(seen.provider[0].body, '{"amount":5}');
  assert.ok(!text.includes(REAL_TOKEN), 'an echoed credential must be removed from the response');
  await close();
});

test('outbound: unknown stand-ins and revoked credentials are refused at the gateway', async () => {
  const { gateway, vault, seen, close } = await setup();
  const unknown = await fetch(`${gateway.outUrl('acmepay')}/v1/payments`, { method: 'POST', headers: { authorization: 'Bearer bf_local_guess' } });
  assert.equal(unknown.status, 401);
  const real = await fetch(`${gateway.outUrl('acmepay')}/v1/payments`, { method: 'POST', headers: { authorization: `Bearer ${REAL_TOKEN}` } });
  assert.equal(real.status, 401, 'the gateway is not a way to use a token one already has');
  const standIn = gateway.grantToken('vault://acmepay/api-token', 'acmepay', 'shop');
  await vault.set('vault://acmepay/api-token', { kind: 'api_token', service: 'acmepay', value: null, revokedAt: 'now' });
  const revoked = await fetch(`${gateway.outUrl('acmepay')}/v1/payments`, { method: 'POST', headers: { authorization: `Bearer ${standIn}` } });
  assert.equal(revoked.status, 401);
  gateway.revokeTarget('shop');
  assert.equal(seen.provider.length, 0);
  await close();
});

test('inbound: a provider webhook is verified with the real secret and re-signed with the stand-in', async () => {
  const { gateway, seen, close, appUrl } = await setup();
  const localSecret = gateway.grantWebhook('vault://acmepay/webhook-secret', 'acmepay', 'shop', appUrl);
  const raw = JSON.stringify({ type: 'payment.succeeded', data: { reference: 'ord_1' } });
  const { verify, sign } = acmepay.kinds.webhook;

  const good = await fetch(gateway.inUrl('shop', 'acmepay'), { method: 'POST', headers: { 'content-type': 'application/json', ...sign(raw, REAL_SECRET) }, body: raw });
  assert.equal(good.status, 200);
  assert.equal(seen.app.length, 1);
  assert.equal(seen.app[0].body, raw);
  assert.ok(verify({ 'acmepay-signature': seen.app[0].signature }, raw, localSecret), 'the application can verify with its stand-in');
  assert.ok(!verify({ 'acmepay-signature': seen.app[0].signature }, raw, REAL_SECRET), 'the forwarded signature is not made with the real secret');

  const forged = await fetch(gateway.inUrl('shop', 'acmepay'), { method: 'POST', headers: sign(raw, 'whsec_guess_0000000000000000'), body: raw });
  assert.equal(forged.status, 400);
  const withStandIn = await fetch(gateway.inUrl('shop', 'acmepay'), { method: 'POST', headers: sign(raw, localSecret), body: raw });
  assert.equal(withStandIn.status, 400, 'a leaked stand-in cannot forge provider webhooks');
  assert.equal(seen.app.length, 1);
  await close();
});
