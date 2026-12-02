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
- **A project skill and settings for Claude Code**: with them the agent reaches for Blindfold by itself instead of asking the human.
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
| Claude Code | 2.x | Proprietary (Anthropic) | Wrote the project; runs the extended scenario |

No other dependencies, no native modules: `npm install --ignore-scripts` is enough.

The same three commands (`npm install --ignore-scripts`, `npm test`, `npm run demo`) run on Windows, macOS and Linux with Node 20 and 24 in GitHub Actions: [.github/workflows/everyday.yml](../.github/workflows/everyday.yml). Nothing in the project is platform-specific: no OS keychain, no shell syntax in the npm scripts, child processes are started through Node itself.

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

Unit tests (13, on `node:test`, no extra dependencies): `npm test`.

### Extended: the same task done by Claude Code

This is the real proof that the agent does not stop. It needs your own Claude Code; nothing else.

1. In your terminal, in the `Everyday` folder: `npm run setup`. It asks for a master password, creates the vault and the configuration in `~/.blindfold` (or `BLINDFOLD_HOME`), and connects the demo identity.
2. In a second terminal: `npm run services`. Keep it open.
3. Open Claude Code in the `Everyday` folder and accept the trust dialog. The folder's `.mcp.json` connects the Blindfold server, `.claude/settings.json` allows its tools and denies reading `~/.blindfold`, and the skill in `.claude/skills/blindfold` tells the agent to use Blindfold instead of asking you.
4. Ask: `Connect AcmePay payments to the shop and prove a test payment goes through.`
5. Expected: the agent calls `describe_service`, `register`, `provision` twice and `deliver`, then makes a test checkout with `curl` and reports an order in the status `paid`. It does not ask you for an account, a key or a secret.
6. Optional: save the transcript and run `npm run scan -- <file>`. It searches the file for every value in the vault and prints the count.

A recorded session, exactly as it ran during the event, is in [docs/claude-code-session.md](docs/claude-code-session.md): 16 turns, 28 seconds, 0 questions to the human, leak scan of the raw transcript 0 found.

To lock the vault afterwards: `npm run setup -- --lock`. Blindfold never deletes `~/.blindfold`; remove the folder yourself when you are done.

Bad input that is handled: unknown service, kind, target or reference; scopes outside the recipe; a variable the target does not accept; missing setup; provider not running; a taken port; a damaged or locked vault (never overwritten); oversized or non-JSON request bodies in the local services. Each answers with a message and a hint, not a stack trace.

## How we used Claude Code

Claude Code wrote the whole project in one working session: the expected result, the spec, the code, the tests and this README. The design is in [docs/spec.md](docs/spec.md), the running record with times and commits in [docs/claude-code-log.md](docs/claude-code-log.md).

What carried the work: one long autonomous run with the whole design in context; MCP (the product is an MCP server, and the demo is an MCP client); a project skill and permission rules; headless mode (`claude -p` with a JSON stream) to run and record the real session; web search to compare with existing tools; a second-opinion review of its own plan before coding.

Three examples of where it helped and what had to be corrected:

1. **The base path in one pass.** From the spec, Claude Code wrote the vault, the broker, the recipe, the delivery target, the MCP server, two local services and the demo, about 1,200 lines in 20 files, in seven minutes. Checked by the demo's own assertions and by a fresh clone in an empty home directory: both passed on the first run. *Corrected:* nothing in the code, but the plan behind it had been wrong twice (next example).
2. **It narrowed the product to what was easy, and its own plan contradicted itself.** The first design had the human paste one account key per service. The owner rejected it: the whole point is that development does not stop, so registration by the agent became part of the scenario (OpenID Connect, bounded by an allow-list). A second-opinion review of the plan also found that the demo relied on `revoke` while the scope had cut it, and that the webhook would have been registered for a port the shop did not have yet. All three were fixed before the first line of code.
3. **The first real session stopped on a permission prompt.** Claude Code ran itself headless against the finished server. The run ended in 25 seconds with "the session refused both Blindfold tools": in an untrusted workspace the project's allow rules are ignored. That is exactly the kind of stop the product exists to remove. *Corrected:* the recorded run passes the allowed tools explicitly, and this README tells reviewers to accept the trust dialog. The second run finished the task in 28 seconds with no question to the human; Claude Code then scanned its own transcript for the four vault values and found none.

## Limits

- The services in the demo are local. They speak the real protocols, but they are not Stripe or Google. Signing up on real services needs a browser and a consent screen and often a captcha; Blindfold does not bypass captchas.
- An agent with an unrestricted shell under the same OS user can read the session key from the Blindfold home. Blindfold protects against accidental exposure and one-step attacks ("print the key"), not against a hostile agent on the same account.
- An agent that rewrites the receiving application can make it reveal its own environment.
- The leak scan matches whole values in four encodings. It does not detect partial or otherwise transformed values.
