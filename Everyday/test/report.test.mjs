import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReport, parseAudit } from '../src/report.mjs';

const line = (tool, args, outcome, time = '2026-12-02T13:08:13.000Z') => JSON.stringify({ time, tool, args, outcome });

test('the owner report lists accounts, secrets, deliveries, gateway calls and revocations', () => {
  const log = [
    line('preflight', { services: ['acmepay'] }, { ok: true }),
    line('register', { service: 'acmepay' }, { ok: true, ref: 'vault://acmepay/account', terms: 'version 2026-12' }),
    line('provision', { service: 'acmepay', kind: 'api_token', scopes: ['payments:write'] }, { ok: true, ref: 'vault://acmepay/api-token' }),
    line('provision', { service: 'acmepay', kind: 'webhook', target: 'shop' }, { ok: true, ref: 'vault://acmepay/webhook-secret' }),
    line('deliver', { target: 'shop', env: { ACMEPAY_TOKEN: 'vault://acmepay/api-token' } }, { ok: true, status: 'running' }),
    line('gateway.out', { target: 'shop', service: 'acmepay', method: 'POST', path: '/v1/payments', ref: 'vault://acmepay/api-token' }, { ok: true, status: 201 }),
    line('gateway.out', { target: 'shop', service: 'acmepay', method: 'POST', path: '/v1/payments', ref: 'vault://acmepay/api-token' }, { ok: true, status: 201 }),
    line('gateway.in', { target: 'shop', service: 'acmepay', ref: 'vault://acmepay/webhook-secret' }, { ok: true, status: 200 }),
    line('gateway.in', { target: 'shop', service: 'acmepay', ref: 'vault://acmepay/webhook-secret' }, { ok: false, status: 400, reason: 'bad signature' }),
    line('revoke', { ref: 'vault://acmepay/api-token' }, { ok: true, status: 'revoked' }, '2026-12-02T13:09:00.000Z'),
  ].join('\n');
  const text = buildReport(parseAudit(log)).join('\n');
  assert.match(text, /Accounts registered: acmepay \(terms: version 2026-12\)/);
  assert.match(text, /vault:\/\/acmepay\/api-token \[payments:write\]/);
  assert.match(text, /vault:\/\/acmepay\/webhook-secret for shop/);
  assert.match(text, /shop: ACMEPAY_TOKEN/);
  assert.match(text, /shop -> acmepay POST \/v1\/payments with vault:\/\/acmepay\/api-token: 201 \(x2\)/);
  assert.match(text, /verified and forwarded: 1 of 2/);
  assert.match(text, /refused \(bad stand-in, bad signature, revoked\): 1/);
  assert.match(text, /Revoked: vault:\/\/acmepay\/api-token/);
  assert.match(text, /13:08:13\.000Z to 2026-12-02T13:09:00\.000Z, 10 entries/);
});

test('the owner report survives an empty log and damaged lines', () => {
  assert.match(buildReport(parseAudit('')).join('\n'), /audit log is empty/);
  const damaged = parseAudit(`not json\n${line('register', { service: 'acmemail' }, { ok: true })}\n{"no":"tool"}\n[1,2]\n`);
  assert.equal(damaged.entries.length, 1);
  assert.equal(damaged.unreadable, 3);
  const text = buildReport(damaged).join('\n');
  assert.match(text, /Accounts registered: acmemail/);
  assert.match(text, /could not be read: 3/);
  assert.match(buildReport(parseAudit('garbage\n')).join('\n'), /could not be read: 1/);
});
