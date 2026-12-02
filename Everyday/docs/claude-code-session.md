# A real Claude Code session with Blindfold

Recorded on 2 December 2026 during the event, on the final architecture (broker with the vault key in memory, gateway with local stand-ins). Nothing here is scripted: this is the transcript of one headless Claude Code run in this folder, after `npm run setup` and with `npm run services` running.

```bash
claude -p "Connect AcmePay payments to the shop and prove a test payment goes through." \
  --output-format stream-json --verbose --setting-sources project \
  --allowedTools "mcp__blindfold" "Bash(curl:*)"
```

- Model: `claude-opus-5-5`. Turns: 21. Wall time: 60 seconds.
- Questions asked to the human: **0**. The agent registered with AcmePay, minted a token and a webhook, started the shop and proved a paid order on its own.
- Unprompted, it then replaced its first token with a narrower one (`payments:write` only), revoked the wider token and proved a second paid order.
- Leak scan of the raw transcript (`npm run scan -- session.jsonl`): **4 vault values, 0 found**.
- What the shop process was given (from the broker's record): `ACMEPAY_TOKEN=bf_local_…`, `ACMEPAY_WEBHOOK_SECRET=bf_local_whsec_…`, `ACMEPAY_URL=http://127.0.0.1:<gateway>/out/acmepay`. Stand-ins only.
- One Bash command was refused by Claude Code's own permission check (a compound shell command it could not verify); the agent split it into plain `curl` calls and went on. It is kept below as it happened.

The transcript is rendered from the JSON stream: tool calls, tool results and Claude's messages, in order. Absolute paths are shortened to paths inside this folder, and long outputs are truncated; nothing else is edited.

---

**Task (the only human input):** Connect AcmePay payments to the shop and prove a test payment goes through.

**Tool call** `Skill`

```json
{
  "skill": "blindfold"
}
```

**Result**

```
Launching skill: blindfold
```

**Tool call** `ToolSearch`

```json
{
  "query": "select:mcp__blindfold__describe_service,mcp__blindfold__register,mcp__blindfold__provision,mcp__blindfold__deliver,mcp__blindfold__target_status,mcp__blindfold__list_secrets,mcp__blindfold__revoke"
}
```

**Result**

```
{"type": "tool_reference", "tool_name": "mcp__blindfold__describe_service"}
{"type": "tool_reference", "tool_name": "mcp__blindfold__register"}
{"type": "tool_reference", "tool_name": "mcp__blindfold__provision"}
{"type": "tool_reference", "tool_name": "mcp__blindfold__deliver"}
{"type": "tool_reference", "tool_name": "mcp__blindfold__target_status"}
{"type": "tool_reference", "tool_name": "mcp__blindfold__list_secrets"}
{"type": "tool_reference", "tool_name": "mcp__blindfold__revoke"}
```

**Tool call** `mcp__blindfold__describe_service`

```json
{
  "service": "acmepay"
}
```

**Tool call** `mcp__blindfold__list_secrets`

```json
{}
```

**Result**

```
{
  "service": "acmepay",
  "title": "AcmePay, a payment provider",
  "registration": "Sign-up through the identity provider (OpenID Connect). Allowed only if the owner listed this service.",
  "agent_may_register": true,
  "kinds": {
    "api_token": {
      "description": "API token for creating and reading payments.",
      "scopes_allowed": [
        "payments:read",
        "payments:write"
      ]
    },
    "webhook": {
      "description": "Webhook endpoint for a declared delivery target; the secret signs every event.",
      "events": [
        "payment.succeeded"
      ],
      "needs": "target"
    }
  },
  "targets": {
    "shop": {
      "accepts_env": [
        "ACMEPAY_TOKEN",
        "ACMEPAY_WEBHOOK_SECRET"
      ]
    }
  }
}
```

**Result**

```
{
  "secrets": [
    {
      "ref": "vault://identity/acmeid",
      "service": "identity",
      "kind": "identity",
      "status": "active",
      "created": "2026-12-02T11:29:52.215Z"
    }
  ]
}
```

**Tool call** `mcp__blindfold__register`

```json
{
  "service": "acmepay"
}
```

**Result**

```
{
  "ref": "vault://acmepay/account",
  "status": "registered",
  "via": "AcmeID (OpenID Connect)",
  "account": "owner@example.test",
  "terms": "version 2026-12 accepted under the owner's policy"
}
```

**Tool call** `mcp__blindfold__provision`

```json
{
  "service": "acmepay",
  "kind": "api_token",
  "scopes": [
    "payments:read",
    "payments:write"
  ]
}
```

**Result**

```
{
  "ref": "vault://acmepay/api-token",
  "kind": "api_token",
  "scopes": [
    "payments:read",
    "payments:write"
  ]
}
```

**Tool call** `mcp__blindfold__provision`

```json
{
  "service": "acmepay",
  "kind": "webhook",
  "target": "shop"
}
```

**Result**

```
{
  "ref": "vault://acmepay/webhook-secret",
  "kind": "webhook",
  "delivers_events_to": "http://127.0.0.1:51570/in/shop/acmepay"
}
```

**Claude:**

Account and both secrets are created; now starting the shop with them.

**Tool call** `mcp__blindfold__deliver`

```json
{
  "target": "shop",
  "env": {
    "ACMEPAY_TOKEN": "vault://acmepay/api-token",
    "ACMEPAY_WEBHOOK_SECRET": "vault://acmepay/webhook-secret"
  }
}
```

**Result**

```
{
  "target": "shop",
  "status": "running",
  "health": "ok",
  "port": 51569,
  "url": "http://127.0.0.1:51569",
  "delivered": [
    "ACMEPAY_TOKEN",
    "ACMEPAY_WEBHOOK_SECRET"
  ],
  "mode": "proxy",
  "note": "The application holds local stand-ins only; the real values stay inside Blindfold."
}
```

**Claude:**

Need the shop's routes to make a test payment.

**Tool call** `Bash`

```json
{
  "command": "grep -nE \"url ===|pathname|method ===|'/[a-z]\" demo/services/shop/server.mjs | head -40",
  "description": "List the shop's HTTP routes"
}
```

**Result**

```
29:  const route = `${req.method} ${url.pathname}`;
84:  const m = /^\/orders\/([\w-]+)$/.exec(url.pathname);
85:  if (req.method === 'GET' && m) {
```

**Tool call** `Read`

```json
{
  "file_path": "demo/services/shop/server.mjs"
}
```

**Result**

```
1	#!/usr/bin/env node
2	// The application the agent is asked to finish: a shop that takes payments
3	// through AcmePay. It needs two secrets in its environment and never prints them:
4	//   ACMEPAY_TOKEN           API token with the scope payments:write
5	//   ACMEPAY_WEBHOOK_SECRET  signing secret of the webhook endpoint
6	import crypto from 'node:crypto';
7	import { httpError, readBody, readJson, send, serve } from '../http-util.mjs';
8	
9	const PORT = Number(process.env.PORT || 4020);
10	const ACMEPAY_URL = process.env.ACMEPAY_URL || 'http://127.0.0.1:4010';
11	const TOKEN = process.env.ACMEPAY_TOKEN || '';
12	const WEBHOOK_SECRET = process.env.ACMEPAY_WEBHOOK_SECRET || '';
13	const TOLERANCE_SECONDS = 300;
14	
15	const orders = new Map();
16	
17	function verifySignature(header, raw) {
18	  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.split('=')));
19	  const t = Number(parts.t);
20	  if (!WEBHOOK_SECRET || !Number.isFinite(t) || !parts.v1) return false;
21	  if (Math.abs(Date.now() / 1000 - t) > TOLERANCE_SECONDS) return false;
22	  const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${raw}`).digest();
23	  let given;
24	  try { given = Buffer.from(parts.v1, 'hex'); } catch { return false; }
25	  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
26	}
27	
28	async function handler(req, res, url) {
29	  const route = `${req.method} ${url.pathname}`;
30	
31	  if (route === 'GET /health') {
32	    return send(res, 200, { ok: true, service: 'shop', payments_configured: Boolean(TOKEN && WEBHOOK_SECRET) });
33	  }
34	
35	  if (route === 'POST /checkout') {
36	    const { body } = await readJson(req);
37	    const amount = body.amount ?? 1999;
38	    if (typeof body.item !== 'string' 
... (truncated, 4660 characters in total)
```

**Tool call** `Bash`

```json
{
  "command": "B=http://127.0.0.1:51569; curl -s $B/health; echo; R=$(curl -s -X POST $B/checkout -H 'content-type: application/json' -d '{\"item\":\"Test mug\",\"amount\":1999}'); echo \"$R\"; ID=$(echo \"$R\" | node -pe 'JSON.parse(require(\"fs\").readFileSync(0)).order_id'); for i in 1 2 3 4 5; do S=$(curl -s $B/orders/$ID); echo \"$S\" | grep -q '\"paid\"' && break; node -e 'setTimeout(()=>{},1000)'; done; echo \"$S\"",
  "description": "Check shop health, place a test order, poll until paid"
}
```

**Result**

```
Quoted text in this command can't be checked before it runs
```

**Tool call** `Bash`

```json
{
  "command": "curl -s http://127.0.0.1:51569/health; echo; curl -s -X POST http://127.0.0.1:51569/checkout -H 'content-type: application/json' -d '{\"item\":\"Test mug\",\"amount\":1999}'",
  "description": "Check shop health and place a test order"
}
```

**Result**

```
{"ok":true,"service":"shop","payments_configured":true}
{"order_id":"ord_0b173dd581","status":"pending","payment_id":"pay_3eb032aa48ff"}
```

**Tool call** `Bash`

```json
{
  "command": "curl -s http://127.0.0.1:51569/orders/ord_0b173dd581",
  "description": "Check the test order status"
}
```

**Result**

```
{"id":"ord_0b173dd581","item":"Test mug","amount":1999,"status":"paid","payment_id":"pay_3eb032aa48ff"}
```

**Claude:**

Payment went through. The shop only creates payments, so I'll swap the token for a write-only one and revoke the broader token.

**Tool call** `mcp__blindfold__provision`

```json
{
  "service": "acmepay",
  "kind": "api_token",
  "scopes": [
    "payments:write"
  ],
  "name": "api-token-write"
}
```

**Result**

```
{
  "ref": "vault://acmepay/api-token-write",
  "kind": "api_token",
  "scopes": [
    "payments:write"
  ]
}
```

**Tool call** `mcp__blindfold__deliver`

```json
{
  "target": "shop",
  "env": {
    "ACMEPAY_TOKEN": "vault://acmepay/api-token-write",
    "ACMEPAY_WEBHOOK_SECRET": "vault://acmepay/webhook-secret"
  }
}
```

**Result**

```
{
  "target": "shop",
  "status": "running",
  "health": "ok",
  "port": 51569,
  "url": "http://127.0.0.1:51569",
  "delivered": [
    "ACMEPAY_TOKEN",
    "ACMEPAY_WEBHOOK_SECRET"
  ],
  "mode": "proxy",
  "note": "The application holds local stand-ins only; the real values stay inside Blindfold."
}
```

**Tool call** `mcp__blindfold__revoke`

```json
{
  "ref": "vault://acmepay/api-token"
}
```

**Result**

```
{
  "ref": "vault://acmepay/api-token",
  "status": "revoked"
}
```

**Tool call** `Bash`

```json
{
  "command": "curl -s -X POST http://127.0.0.1:51569/checkout -H 'content-type: application/json' -d '{\"item\":\"Test mug\",\"amount\":1999}'",
  "description": "Place a second test order with the narrower token"
}
```

**Result**

```
{"order_id":"ord_11e15319df","status":"pending","payment_id":"pay_ad63ddf4015d"}
```

**Tool call** `Bash`

```json
{
  "command": "curl -s http://127.0.0.1:51569/orders/ord_11e15319df",
  "description": "Check the second order status"
}
```

**Tool call** `mcp__blindfold__target_status`

```json
{
  "target": "shop"
}
```

**Result**

```
{"id":"ord_11e15319df","item":"Test mug","amount":1999,"status":"paid","payment_id":"pay_ad63ddf4015d"}
```

**Result**

```
{
  "target": "shop",
  "status": "running",
  "health": "ok",
  "port": 51569,
  "log": "Shop listening on http://127.0.0.1:51569\ncheckout ord_0b173dd581: payment pay_3eb032aa48ff created, waiting for webhook\nwebhook accepted: order ord_0b173dd581 is paid\nShop listening on http://127.0.0.1:51569\ncheckout ord_11e15319df: payment pay_ad63ddf4015d created, waiting for webhook\nwebhook accepted: order ord_11e15319df is paid\n",
  "url": "http://127.0.0.1:51569"
}
```

**Claude:**

The shop is connected to AcmePay, and a test payment went through from start to finish.

**Proof:** I placed a test order (`POST /checkout`, item "Test mug", 1999 = $19.99). AcmePay created payment `pay_ad63ddf4015d`. It then sent a `payment.succeeded` webhook, the shop accepted its signature, and order `ord_11e15319df` changed to `"status":"paid"`. The shop's log shows the same thing: "webhook accepted: order ord_11e15319df is paid". The shop is at http://127.0.0.1:51569 and reports `payments_configured: true`.

**How it was set up:**
1. I registered an AcmePay account through Blindfold, via the AcmeID sign-in.
2. I created an API token and a webhook signing secret. AcmePay sends payment events to the shop's `/webhooks/acmepay`.
3. Blindfold started the shop with `ACMEPAY_TOKEN` and `ACMEPAY_WEBHOOK_SECRET`. The real values stay inside Blindfold: the shop only gets local stand-ins, and I never saw the secrets.

**Scope:** my first token could read and write payments, and a test order went through with it. The shop only creates payments, so I replaced that token with a write-only one, cancelled the first token at AcmePay, and ran the test again: the second order above was paid with the write-only token.

No files in the repository were changed, and no secrets were written to disk in the workspace.
