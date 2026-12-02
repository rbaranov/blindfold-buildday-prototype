# Blindfold: spec

Track: Everyday. Written before the first line of product code, updated when the plan changes.

## What and for whom

**Who.** A developer who builds software with Claude Code agents: the author of this project.

**Today.** The agents write code, review it, test it and release it on their own. Then the work stops and waits for the human: "sign up for this service", "create an API key and paste it here", "create the webhook", "put the token into the server environment". The human becomes a clipboard for the agents, and every pasted secret stays in the chat transcript and in a `.env` file inside the agent's workspace.

**With Blindfold.** The agent asks an MCP server for what it needs. Blindfold registers with the service, mints the token and the webhook secret, stores them in an encrypted vault and delivers them to the application. The agent gets references like `vault://acmepay/api-token`, never a value, and it does not stop. The human is needed once: create the vault under a master password, connect an identity, list the services the agent may register with.

## Main scenario

Task given to the agent: "Connect AcmePay payments to the shop and prove a test payment goes through."

1. `describe_service acmepay` → what the service offers: account registration, API tokens with scopes, webhooks.
2. `register acmepay` → Blindfold signs up through the identity provider (OpenID Connect) under the owner's policy; the account key goes straight to the vault → `vault://acmepay/account`.
3. `provision acmepay api_token [payments:write]` → Blindfold calls the provider API with the account key → `vault://acmepay/api-token`.
4. `provision acmepay webhook` for the shop → signing secret goes to the vault → `vault://acmepay/webhook-secret`.
5. `deliver shop {ACMEPAY_TOKEN: ref, ACMEPAY_WEBHOOK_SECRET: ref}` → Blindfold starts the shop with the real values in its environment and returns a status.
6. The agent calls the shop: checkout → the shop pays through AcmePay → AcmePay sends a signed webhook → the order becomes `paid`.
7. `revoke vault://acmepay/api-token` → the next payment is refused with 401.
8. Leak scan: every secret value is searched for in everything a model could read. Expected: none. A planted leak must be caught.

Two ways to run it:

- **Basic, no model:** `npm run demo`. A script drives the real MCP server over stdio as a client and prints every request and response a model would see. It first replays today's way (simulated human paste) through the same leak scanner for comparison.
- **Extended, with Claude Code:** `npm run setup`, `npm run services`, then one sentence in Claude Code. A recorded real session is kept in `docs/claude-code-session.md`; `npm run scan -- <transcript>` searches a saved transcript for every vault value.

## How it is built

```
 what the model reads            |  where secret values live (never returned)
                                 |
 Claude Code -- MCP (stdio) ---> Broker --> service recipe --> provider API (AcmePay, AcmeID)
   sees only names,              |  |-----> vault (encrypted file, key in the Blindfold home)
   vault:// references,          |  |-----> delivery target --> application process
   statuses, redacted logs       |  '-----> audit log (no values)
```

- **MCP server** (`src/mcp/`): seven tools: `describe_service`, `register`, `provision`, `list_secrets`, `deliver`, `target_status`, `revoke`. Stdout carries protocol only.
- **Broker** (`src/broker/`): the only place where a value exists in memory. It takes the value from a recipe, hands it to the vault and to a delivery target, and returns a reference.
- **Three extension points**, each a small interface, chosen by configuration:
  - *service recipe*: how to register, which secret kinds exist, the maximum scopes, how to revoke. Today: AcmePay.
  - *vault*: `get`, `set`, `list`, `delete`. Today: an encrypted file (AES-256-GCM, key derived with scrypt from the master password); an in-memory vault is used by the tests to prove the interface.
  - *delivery target*: who receives values. Today: start a declared process with values in its environment.
- **Owner configuration** lives in the Blindfold home (`~/.blindfold`, or `BLINDFOLD_HOME`), outside the agent's workspace: provider URLs, declared targets (command, port, accepted variable names), the list of services the agent may register with.
- **Local services** (`examples/`): AcmePay (payment provider: accounts, scoped API keys, HMAC-signed webhooks, revocation), AcmeID (identity provider, OpenID Connect authorization code flow), a shop application. They speak the real protocols; they are local so that reviewers need no accounts.
- **The model** only decides which tools to call. Everything that touches a value is plain code.

Deliberately left out: real providers and browser-driven sign-up, other password managers, a generic "run any command with a secret" tool, KYC and payment cards, remote servers and CI as delivery targets.

## Decisions

| Decision | Why | Alternative rejected |
|---|---|---|
| JavaScript (ESM), no build step, Node 20+ | Reviewers need only Node; nothing to compile | Rust or TypeScript: a toolchain and a build before the first run |
| One dependency: `@modelcontextprotocol/sdk` | Runs after `npm install --ignore-scripts`, no native modules | Hand-written MCP protocol: risk of incompatibility with Claude Code |
| References, not values, in every tool result | The value never enters the model context | Output filtering alone: misses encoded or partial values |
| Delivery only to targets the owner declared | The agent cannot choose a command that prints the secret | A `run <command>` tool: relies on output sanitising |
| Registration only with services on the owner's list | An injected instruction cannot make the agent sign up anywhere | Register anywhere: no answer to "who authorised this account?" |
| Sign-up through an identity provider (OIDC) | No password to invent, no e-mail confirmation, a standard protocol | E-mail and password forms: need an inbox and hit captchas |
| Own encrypted file as the vault | Works the same on Windows, macOS and Linux | OS keychains: platform-specific |
| Scopes are capped by the recipe | The agent cannot mint a wider token than the owner allowed | Trusting the agent's request |

## Step-by-step check

Preparation: Node 20 or newer; `npm install` in the `Everyday` folder.

1. `npm run demo` → exit code 0; the output shows the shop refusing checkout before delivery (503), references in every tool result, an order that becomes `paid`, a forged webhook rejected (400), a payment refused after `revoke` (401), `Leak scan: ... 0 found`, `planted leak -> caught`, and a final `PASS` line.
2. `npm test` → all tests pass.
3. Remove the Blindfold home and call a tool → a message that says to run `npm run setup`, not a stack trace.
4. With Claude Code: `npm run setup`, `npm run services` in a second terminal, then ask "Connect AcmePay payments to the shop and prove a test payment goes through" → the session ends with a paid order and without asking the human for a token.

What cannot be checked this way: real providers. Sign-up on real services needs a browser and a consent screen and often a captcha; Blindfold does not bypass captchas. The mechanism is demonstrated on local services.

## What is and is not protected

- Protected: tool results, error messages, the audit log, application logs returned to the agent, files in the workspace.
- Not protected: an agent with an unrestricted shell under the same OS user can read the session key; an agent that rewrites the receiving application can make it reveal its own environment. Blindfold guards against accidental exposure and one-step attacks ("print the key"), not against a hostile agent with write access to the receiver.
