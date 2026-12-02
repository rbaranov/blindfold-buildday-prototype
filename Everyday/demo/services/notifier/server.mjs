#!/usr/bin/env node
// A tiny application for the real-service run: it sends a notification through
// ntfy.sh as its account. It needs one secret in its environment and never
// prints it:
//   NTFY_TOKEN  access token of the account
// NTFY_URL is where it reaches the service. Blindfold starts it with a local
// stand-in and the gateway URL, so the real token never enters this process.
import { httpError, send, serve } from '../http-util.mjs';

const PORT = Number(process.env.PORT || 4050);
const NTFY_URL = process.env.NTFY_URL || 'https://ntfy.sh';
const TOKEN = process.env.NTFY_TOKEN || '';

async function ntfy(method, path, body) {
  let res;
  try {
    res = await fetch(NTFY_URL + path, {
      method,
      headers: { accept: 'application/json', authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'text/plain' } : {}) },
      body,
      signal: AbortSignal.timeout(40000),
    });
  } catch {
    throw httpError(502, 'service_unreachable', 'ntfy.sh does not answer.');
  }
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, json };
}

async function handler(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, configured: Boolean(TOKEN) });
  if (req.method === 'POST' && url.pathname === '/notify') {
    if (!TOKEN) throw httpError(503, 'not_configured', 'NTFY_TOKEN is not set.');
    // Who am I at the service? Only a valid token gets an answer with a user name.
    const me = await ntfy('GET', '/v1/account');
    if (me.status !== 200 || !me.json?.username) {
      console.log(`notification refused: HTTP ${me.status}`);
      return send(res, me.status === 401 ? 401 : 502, { error: me.status === 401 ? 'invalid_token' : 'provider_error', status: me.status });
    }
    const topic = `${me.json.username}-demo`;
    const sent = await ntfy('POST', `/${topic}`, 'Sent by an application that never held the real token.');
    if (sent.status !== 200) return send(res, 502, { error: 'provider_error', status: sent.status });
    console.log(`notification ${sent.json.id} published to ${topic} as ${me.json.username}`);
    // The service lists the account's tokens in this answer. What this process
    // received in place of the real token is passed on, to show what it saw.
    return send(res, 200, { username: me.json.username, topic, message_id: sent.json.id, tokens_as_seen: (me.json.tokens || []).map((t) => t.token) });
  }
  throw httpError(404, 'not_found', `No route ${req.method} ${url.pathname}.`);
}

serve('Notifier', PORT, handler);
