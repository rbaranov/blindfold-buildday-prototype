# A second service: AcmeMail

The claim under test: a new service is one recipe file plus configuration, even when the provider is shaped differently from the first one.

## What was added

- `demo/services/acmemail/server.mjs`: a local transactional e-mail provider. Sign-up only through AcmeID (OpenID Connect, PKCE, verified RS256 ID token) as its own client `acmemail`; there is no unauthenticated route that creates an account or returns a key. API keys travel in the header `x-acmemail-key`, carry permissions from `mail:send` and `mail:read`, are shown once and stored hashed. `POST /v1/messages` answers 202 and then calls the account's webhook endpoints with `message.delivered`. Webhooks are signed as `x-acmemail-signature: sha512=<base64 of HMAC-SHA512 over the raw body>`, without a timestamp.
- `demo/recipes/acmemail.mjs`: the recipe. Kinds `api_key` (role `credential`, `inject` and the new `extract`, both on `x-acmemail-key`) and `webhook` (role `signature`, `verify` and `sign` for the sha512 scheme), plus `register` with both redirect checks, `provision`, `revoke`.
- `src/broker/gateway.mjs`: the outbound path no longer assumes `Authorization: Bearer`. For each `credential` kind of the service's recipe it asks `kind.extract(headers)`, and falls back to the Bearer token when the kind has no `extract`. The AcmePay recipe is unchanged and keeps working. Only `content-type`, `accept` and `idempotency-key` are forwarded, so the header that carried the stand-in never reaches the provider; `inject` sets the real credential.
- `src/broker/broker.mjs`: three expressions. A target may declare `webhookPaths: { <service>: <path> }`; the old single `webhookPath` stays as the fallback.
- `demo/services/shop/server.mjs`: when an order becomes `paid` and `ACMEMAIL_KEY` is set, the shop sends a receipt through `ACMEMAIL_URL`; `POST /webhooks/acmemail` verifies the sha512 signature with `ACMEMAIL_WEBHOOK_SECRET` and sets `receipt: "delivered"`. Without the AcmeMail variables the order has `receipt: "not_configured"` and everything else is as before. `POST /checkout` accepts an optional `email`.
- `demo/lib.mjs`: port, start entry (data and log in the providers folder), second AcmeID client, pinned recipe, service, policy, consent, the target's `acceptsEnv`, `serviceUrlEnv` and `webhookPaths`. A Blindfold home created before this change has no `acmemail` service; `startServices` then starts AcmeID and AcmePay only.
- `demo/run.mjs`: the agent describes and registers both services, provisions four secrets and delivers them in one `deliver` call. Step 4 requires the order to be `paid` and its receipt `delivered`, and sends one forged AcmeMail webhook to the gateway. The leak scan reads the AcmeMail log too and expects 7 vault values.
- `test/gateway.test.mjs`: two tests for the second service (outbound with the stand-in in `x-acmemail-key`; inbound sha512 webhook).

No change was needed in `src/tools.mjs`, in the vault, in the MCP server or in the AcmePay recipe.

## Final lines of the demo output

`node demo/run.mjs` (exit code 0; the `target_status` lines of step 5 are left out here for length):

```
[4/6] End to end: the delivered values are real
      checkout -> payment pay_7ca1267612c1 created -> signed webhook accepted -> order "paid"
      order paid -> receipt sent through AcmeMail (x-acmemail-key) -> sha512-signed webhook accepted -> receipt "delivered"
      forged webhook sent to the shop -> 400 invalid_signature
      forged webhook sent to the Blindfold gateway -> 400 invalid_signature
      forged AcmeMail webhook sent to the Blindfold gateway -> 400 invalid_signature

[5/6] Limits the agent cannot cross, and revocation
      -> provision {service:"acmepay",kind:"api_token",scopes:["payouts:write"],name:"wide-token"}
      <- {error:"scope_not_allowed",message:"Scopes not allowed by the recipe: payouts:write.",hint:"Allowed scopes: payments:read, payments:write."}
      -> deliver {target:"shop",env:{"ACMEPAY_TOKEN":"vault://acmepay/account"}}
      <- {error:"not_deliverable",message:"vault://acmepay/account is an account key. It never leaves Blindfold.",hint:"Provision a scoped api_token and deliver that instead."}
      the two refused requests changed nothing: another checkout -> order "paid"
      a local process asking the providers for the owner's account or identity -> 409 account_exists, 409 identity_exists
      -> revoke {ref:"vault://acmepay/api-token"}
      <- {ref:"vault://acmepay/api-token",status:"revoked"}
      owner-side check at the provider with the real token: accepted before revoke, 401 invalid_token after
      checkout through the shop after revocation -> 401

[6/6] Leak scan: every secret value against everything a model could read
      7 values x 8 surfaces (tool results and errors, audit log, application log, provider logs, demo output, workspace files, application environment, Blindfold home on disk; 46 workspace files),
      raw, base64, hex and URL-encoded: 0 found
      control: a planted base64 leak -> caught

PASS. Stops waiting for a human: 0 (today: 4). Places where a model can read a secret value: 0.
      The application holds local stand-ins only. No key file exists: every file in the Blindfold home was scanned too.
      One-time owner setup: a vault under a master password, an identity, a list of allowed services.
      See README.md for what is not protected.
```

`BLINDFOLD_VAULT=kdbx node demo/run.mjs` ends with the same `7 values x 8 surfaces ... 0 found`, `a planted base64 leak -> caught` and `PASS` lines, exit code 0. `npm test`: 29 tests, 29 pass.

The new part of step 3, as the model sees it:

```
      -> describe_service {service:"acmemail"}
      <- (same shape as above) kinds: api_key, webhook; scopes: mail:send, mail:read
      -> register {service:"acmemail"}
      <- {ref:"vault://acmemail/account",status:"registered",via:"AcmeID (OpenID Connect)",account:"owner@example.test",terms:"version 2026-12 accepted under the owner's policy"}
      -> provision {service:"acmemail",kind:"api_key",scopes:["mail:send"]}
      <- {ref:"vault://acmemail/api-key",kind:"api_key",scopes:["mail:send"]}
      -> provision {service:"acmemail",kind:"webhook",target:"shop"}
      <- {ref:"vault://acmemail/webhook-secret",kind:"webhook",delivers_events_to:"http://127.0.0.1:<gateway>/in/shop/acmemail"}
```

## Numbers in the README that change

- Leak scan, step list: `4 values x 8 surfaces` becomes `7 values x 8 surfaces` (the identity session, two account keys, two credentials, two webhook secrets).
- Unit tests: 27 becomes 29 on this branch. Another branch adds tests at the same time, so take the number from `npm test` after the merge.
- The count of workspace files in the leak-scan line grows with every new file (46 at the time of the run above, before this note existed).
- The step list of the expected demo output: step 1 prints an extra line about AcmeMail and the policy line names both services; step 3 has four more calls and one `deliver` with four variables; step 4 has a receipt line and a third forged-webhook line.
- "Stops waiting for a human" stays at 4 and 0: the simulated manual path was not extended.
- The sentence about the recorded Claude Code session scanning "the four vault values" describes an earlier run and stays true for that run.

## Paragraph for the README

A second service, shaped differently: AcmeMail, a transactional e-mail provider. Its API key travels in its own header (`x-acmemail-key`) instead of `Authorization: Bearer`, its keys carry permissions instead of scopes in the provider's API, and its webhooks are signed with HMAC-SHA512 over the raw body in base64, without a timestamp. Adding it took one recipe file (`demo/recipes/acmemail.mjs`, about 150 lines) and configuration: a service entry, the policy, two more accepted variables and a webhook path on the shop target. The agent uses the same tools in the same order, and the shop now sends a receipt through AcmeMail when an order is paid. The core changed in two places, once, for every later service: the gateway asks the recipe where the application presents its credential (`extract`) instead of assuming a Bearer token, and a target can name one webhook path per service. The demo proves it end to end: the order is `paid`, its receipt is `delivered`, a forged AcmeMail webhook is rejected by the gateway, and the leak scan covers 7 values with 0 found.

## Not verified

- A shop with AcmePay alone, the main scenario of the README: a paid order with `receipt: "not_configured"` has no automated check. Only the unconfigured shop of step 1 (503) runs without the AcmeMail variables.
- A Blindfold home created before this change: the branch of `startServices` that skips AcmeMail was written but never run.
- "No key for an existing account without authentication" holds at AcmeMail because no such route exists; step 5 of the demo still probes only AcmePay and AcmeID.
- Windows and Linux: the two demo runs and the tests were run on macOS only (Node 25.8). The code uses no shell syntax and starts processes through `process.execPath`, but the CI matrix has not run on this branch.
- `npm run setup` and `npm run services` (the interactive path with a master password typed by a person) were not run after the change. `demo/services.mjs` was not edited: it starts AcmeMail through `startServices`, but its header comment and messages still name only AcmeID and AcmePay.
- A real Claude Code session against the two services was not recorded; the demo script is the MCP client.
- Revocation of an AcmeMail key or webhook goes through the same broker code as AcmePay and the provider routes exist, but no demo step or test calls it.
