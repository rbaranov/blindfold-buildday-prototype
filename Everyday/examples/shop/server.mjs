#!/usr/bin/env node
// The application the agent is asked to finish: a shop that takes payments
// through AcmePay. It needs two secrets in its environment and never prints them:
//   ACMEPAY_TOKEN           API token with the scope payments:write
//   ACMEPAY_WEBHOOK_SECRET  signing secret of the webhook endpoint
import crypto from 'node:crypto';
import { httpError, readBody, readJson, send, serve } from '../http-util.mjs';

const PORT = Number(process.env.PORT || 4020);
const ACMEPAY_URL = process.env.ACMEPAY_URL || 'http://127.0.0.1:4010';
const TOKEN = process.env.ACMEPAY_TOKEN || '';
const WEBHOOK_SECRET = process.env.ACMEPAY_WEBHOOK_SECRET || '';
const TOLERANCE_SECONDS = 300;

const orders = new Map();

function verifySignature(header, raw) {
  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.split('=')));
  const t = Number(parts.t);
  if (!WEBHOOK_SECRET || !Number.isFinite(t) || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - t) > TOLERANCE_SECONDS) return false;
  const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${raw}`).digest();
  let given;
  try { given = Buffer.from(parts.v1, 'hex'); } catch { return false; }
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function handler(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /health') {
    return send(res, 200, { ok: true, service: 'shop', payments_configured: Boolean(TOKEN && WEBHOOK_SECRET) });
  }

  if (route === 'POST /checkout') {
    const { body } = await readJson(req);
    const amount = body.amount ?? 1999;
    if (typeof body.item !== 'string' || !body.item.trim()) throw httpError(400, 'invalid_request', '"item" is required.');
    if (!Number.isInteger(amount) || amount <= 0) throw httpError(400, 'invalid_request', '"amount" must be a positive integer (minor units).');
    if (!TOKEN || !WEBHOOK_SECRET) {
      throw httpError(503, 'payment_provider_not_configured', 'The shop has no AcmePay token and webhook secret in its environment.');
    }
    const order = { id: `ord_${crypto.randomBytes(5).toString('hex')}`, item: body.item.trim(), amount, status: 'pending', payment_id: null };
    orders.set(order.id, order);
    let payment;
    try {
      payment = await fetch(`${ACMEPAY_URL}/v1/payments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ amount, currency: 'USD', reference: order.id }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      order.status = 'failed';
      console.log(`checkout ${order.id}: payment provider unreachable`);
      throw httpError(502, 'payment_provider_unreachable', `AcmePay does not answer at ${ACMEPAY_URL}.`);
    }
    if (payment.status !== 201) {
      order.status = 'failed';
      console.log(`checkout ${order.id}: provider refused with ${payment.status}`);
      return send(res, 502, { error: 'payment_failed', provider_status: payment.status, order_id: order.id });
    }
    order.payment_id = (await payment.json()).id;
    console.log(`checkout ${order.id}: payment ${order.payment_id} created, waiting for webhook`);
    return send(res, 201, { order_id: order.id, status: order.status, payment_id: order.payment_id });
  }

  if (route === 'POST /webhooks/acmepay') {
    const raw = await readBody(req);
    if (!verifySignature(req.headers['acmepay-signature'], raw)) {
      console.log('webhook rejected: bad signature');
      throw httpError(400, 'invalid_signature', 'The webhook signature does not match.');
    }
    let event;
    try { event = JSON.parse(raw); } catch { throw httpError(400, 'invalid_json', 'Webhook body is not JSON.'); }
    const order = orders.get(event?.data?.reference);
    if (event?.type === 'payment.succeeded' && order) {
      order.status = 'paid';
      console.log(`webhook accepted: order ${order.id} is paid`);
    }
    return send(res, 200, { received: true });
  }

  const m = /^\/orders\/([\w-]+)$/.exec(url.pathname);
  if (req.method === 'GET' && m) {
    const order = orders.get(m[1]);
    if (!order) throw httpError(404, 'not_found', 'No such order.');
    return send(res, 200, order);
  }

  throw httpError(404, 'not_found', `No route ${route}.`);
}

serve('Shop', PORT, handler);
