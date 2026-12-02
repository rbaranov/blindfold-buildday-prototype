import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redact, scan } from '../src/leakscan.mjs';

const secrets = [{ ref: 'vault://svc/token', value: 'tok_live+/=1234567890abcdef' }];

test('finds a value in raw, base64, hex and URL-encoded form', () => {
  const value = secrets[0].value;
  const forms = {
    raw: `here: ${value}`,
    base64: Buffer.from(value).toString('base64'),
    hex: Buffer.from(value).toString('hex'),
    url: `?t=${encodeURIComponent(value)}`,
  };
  for (const [name, text] of Object.entries(forms)) {
    assert.ok(scan({ [name]: text }, secrets).length > 0, `missed the ${name} form`);
  }
});

test('reports nothing for clean text and for references', () => {
  assert.deepEqual(scan({ log: 'delivered vault://svc/token to shop', empty: '' }, secrets), []);
});

test('redact replaces every form with the reference', () => {
  const value = secrets[0].value;
  const dirty = `a ${value} b ${Buffer.from(value).toString('hex')} c`;
  const clean = redact(dirty, secrets);
  assert.deepEqual(scan({ clean }, secrets), []);
  assert.ok(clean.includes('[vault://svc/token]'));
});
