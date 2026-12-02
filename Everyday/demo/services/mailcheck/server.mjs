#!/usr/bin/env node
// A tiny application for the real-service run: it reads its own mailbox at
// mail.tm. It needs one secret in its environment and never prints it:
//   MAILTM_TOKEN  bearer token of the mailbox
// MAILTM_URL is where it reaches the service. Blindfold starts it with a local
// stand-in and the gateway URL, so the real token never enters this process.
import { httpError, send, serve } from '../http-util.mjs';

const PORT = Number(process.env.PORT || 4040);
const MAILTM_URL = process.env.MAILTM_URL || 'https://api.mail.tm';
const TOKEN = process.env.MAILTM_TOKEN || '';

async function mailtm(path) {
  let res;
  try {
    res = await fetch(MAILTM_URL + path, { headers: { accept: 'application/json', authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(20000) });
  } catch {
    throw httpError(502, 'service_unreachable', 'mail.tm does not answer.');
  }
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, json };
}

async function handler(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, configured: Boolean(TOKEN) });
  if (req.method === 'GET' && url.pathname === '/inbox') {
    if (!TOKEN) throw httpError(503, 'not_configured', 'MAILTM_TOKEN is not set.');
    const me = await mailtm('/me');
    if (me.status !== 200) {
      console.log(`mailbox check refused: HTTP ${me.status}`);
      return send(res, me.status === 401 ? 401 : 502, { error: me.status === 401 ? 'invalid_token' : 'provider_error', status: me.status });
    }
    const messages = await mailtm('/messages');
    const list = Array.isArray(messages.json) ? messages.json : messages.json?.['hydra:member'] || [];
    console.log(`mailbox ${me.json.address}: ${list.length} message(s)`);
    return send(res, 200, { address: me.json.address, messages: list.length });
  }
  throw httpError(404, 'not_found', `No route ${req.method} ${url.pathname}.`);
}

serve('Mailcheck', PORT, handler);
