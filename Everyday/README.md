# Blindfold

Track: **Everyday**. Claude Code Build Day Astana, 2 December 2026.

**Blindfold: secure passwords & secrets manager for AI agents.** An MCP server that lets a coding agent sign up for a service, mint API tokens and webhooks, and put them into the application's environment by itself, without stopping to wait for a human and without ever seeing a secret value.

## What it does and who it is for

**Who.** A developer who builds software with Claude Code agents. This is my own everyday problem.

**The problem.** My agents write the code, review it, test it and release it on their own. Then the work stops and waits for me:

- "Please sign up for the service and tell me when it is done."
- "Please create an API key in the dashboard and paste it here."
- "Please create a webhook and paste its signing secret."
- "Please add both values to the server environment."

I become a clipboard for my agents. And every value I paste stays in the chat transcript and in a `.env` file inside the agent's workspace, where the model reads it.

**With Blindfold.** The agent calls an MCP tool instead of asking me. Blindfold talks to the provider, stores the secret in an encrypted vault and starts the application with the real values. The agent only ever gets references such as `vault://acmepay/api-token`. I am needed once: to create the vault under a master password, connect my identity and list the services the agent may register with.

| | Today | With Blindfold |
|---|---|---|
| Stops waiting for a human in the main scenario | 4 | 0 |
| Places where the model can read a secret value | 2 (transcript, `.env`) | 0 |

Both columns are printed by `npm run demo`, which runs the two ways through the same leak scanner.

## What is implemented

- **MCP server** with seven tools: `describe_service`, `register`, `provision`, `list_secrets`, `deliver`, `target_status`, `revoke`. No tool returns a secret value.
- **Registration by the agent**: `register` signs up with a service the way a person clicks "Continue with ...": the OpenID Connect authorization code flow with PKCE against an identity provider, using the owner's identity from the vault. It works only for services on the owner's list; the accepted terms version is written to the audit log.
- **Encrypted vault**: one file, AES-256-GCM, key derived from a master password with scrypt. Node's own crypto, the same on Windows, macOS and Linux.
- **Scoped tokens**: a service recipe caps the scopes the agent may ask for; a wider request is refused.
- **Delivery only to targets the owner declared**: the agent names a target, it cannot choose the command that receives a secret. Account keys and the owner's identity are never delivered anywhere.
- **Revocation** by reference.
- **Audit log** of every request, without values.
- **Leak scan** with a negative control: every stored value is searched for (raw, base64, hex, URL-encoded) in everything a model could read; a planted leak must be caught.
- **Local services** that speak real protocols, so that no accounts are needed: AcmeID (identity provider: OpenID Connect discovery, `/authorize`, `/token`, RS256 ID tokens, JWKS), AcmePay (payment provider: sign-up through AcmeID, scoped API keys, revocation, HMAC-signed webhooks) and a shop application.
- **Three extension points**: service recipes, vaults, delivery targets. A new one is a module and a line of configuration.

Deliberately not there: real providers, other password managers (the vault interface is ready for them), a generic "run any command with a secret" tool.

## Demo

TODO link to the demo video.

## Technologies and third-party components

| Component | Version | License | Used for |
|---|---|---|---|
| Node.js | 20 or newer | MIT | Runtime; `node:crypto`, `node:http`, `node:test` |
| `@modelcontextprotocol/sdk` | 1.32 | MIT | MCP server and the demo's MCP client |
| Claude Code | | | Wrote the project; runs the extended scenario |

No other dependencies, no native modules: `npm install --ignore-scripts` is enough.

All code in this repository was written during the competitive part, 14:00 to 19:00 on 2 December 2026.

## Install and run

Requirements: Node.js 20 or newer. Run the commands in the `Everyday` folder.

```bash
npm install
```

No personal accounts, subscriptions, keys, Docker or network access are needed. Everything runs on `127.0.0.1` and in a temporary folder.

## Check the main scenario

```bash
npm run demo
```

The demo takes a few seconds and exits with code 0 when every check passed. It is a real MCP client that talks to the Blindfold server over stdio and prints every request and response exactly as a model would see it. What to look for:

1. `shop without secrets: POST /checkout -> 503` → the shop cannot take payments yet.
2. `Today's way (simulated)` → 4 stops, and the pasted token is found in 2 places the model can read.
3. `With Blindfold` → `register` answers `registered` through AcmeID; every tool result contains references like `vault://acmepay/api-token`, never a value.
4. `order "paid"` → the delivered token and webhook secret are real: the provider accepted the payment and the shop accepted the signed webhook. A forged signature is rejected with 400.
5. `scope_not_allowed`, `not_deliverable` → the agent cannot mint a wider token or take the account key out.
6. `checkout with the revoked token -> provider answers 401`.
7. `Leak scan: ... 0 found` and `a planted base64 leak -> caught`.
8. The last line starts with `PASS`.

Bad input that is handled: unknown service, kind, target or reference; scopes outside the recipe; a variable the target does not accept; missing setup; provider not running; a taken port; a damaged or locked vault (never overwritten); oversized or non-JSON request bodies in the local services. Each answers with a message and a hint, not a stack trace.

## How we used Claude Code

Claude Code wrote the whole project in one working session: the design, the spec, the code and this README. The design is in [docs/spec.md](docs/spec.md), the running record in [docs/claude-code-log.md](docs/claude-code-log.md).

TODO three examples.

## Limits

- The services in the demo are local. They speak the real protocols, but they are not Stripe or Google. Signing up on real services needs a browser and a consent screen and often a captcha; Blindfold does not bypass captchas.
- An agent with an unrestricted shell under the same OS user can read the session key from the Blindfold home. Blindfold protects against accidental exposure and one-step attacks ("print the key"), not against a hostile agent on the same account.
- An agent that rewrites the receiving application can make it reveal its own environment.
- The leak scan matches whole values in four encodings. It does not detect partial or otherwise transformed values.
