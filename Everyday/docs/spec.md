# Blindfold: spec

Track: Everyday. Written before the first line of product code, updated when the plan changes.

## What and for whom

**Who.** A developer who builds software with Claude Code agents: the author of this project.

**Today.** The agents write code, review it, test it and release it on their own. Then the work stops and waits for the human: "sign up for this service", "create an API key", "create the webhook", "put the token into the server environment". The human does each step by hand while the agents wait. The tempting shortcut, pasting a value into the chat or a `.env` file in the workspace, puts it where the model can read it.

**With Blindfold.** The agent asks an MCP server for what it needs. Blindfold registers with the service, mints the token and the webhook secret, stores them in an encrypted vault and delivers them to the application. The agent gets references like `vault://acmepay/api-token`, never a value, and it does not stop. The human is needed once: create the vault under a master password, connect an identity, list the services the agent may register with.

## Main scenario

Task given to the agent: "Connect AcmePay payments and AcmeMail receipts to the shop. Prove that a test order gets paid and that its receipt is delivered."

0. `preflight [acmepay, acmemail]` → one list at the start: what Blindfold will do by itself and what only the owner can do.
1. `describe_service acmepay` → what the service offers: account registration, API tokens with scopes, webhooks. The same steps are then repeated for AcmeMail, the second service.
2. `register acmepay` → Blindfold signs up through the identity provider (OpenID Connect) under the owner's policy; the account key goes straight to the vault → `vault://acmepay/account`.
3. `provision acmepay api_token [payments:write]` → Blindfold calls the provider API with the account key → `vault://acmepay/api-token`.
4. `provision acmepay webhook` for the shop → signing secret goes to the vault → `vault://acmepay/webhook-secret`.
5. `deliver shop {ACMEPAY_TOKEN: ref, ACMEPAY_WEBHOOK_SECRET: ref, ACMEMAIL_KEY: ref, ACMEMAIL_WEBHOOK_SECRET: ref}` → Blindfold starts the shop with local stand-ins and the gateway URL, and returns a status. The real values stay in the broker.
6. The agent calls the shop: checkout → the shop pays through AcmePay → AcmePay sends a signed webhook → the order becomes `paid`; the receipt goes out through AcmeMail, whose signed webhook makes it `delivered`.
7. `revoke vault://acmepay/api-token` → the next payment is refused with 401.
8. Leak scan: every secret value is searched for in everything a model could read. Expected: none. A planted leak must be caught.

Two ways to run it:

- **Basic, no model:** `npm run demo` (`BLINDFOLD_VAULT=kdbx npm run demo` for the KeePass vault). A script drives the real MCP server over stdio as a client and prints every request and response a model would see. It first replays today's way (the human does each step by hand; the shortcut of pasting a token is put through the same leak scanner) for comparison.
- **Extended, with Claude Code:** `npm run setup`, `npm run services`, then one sentence in Claude Code. A recorded real session is kept in `docs/claude-code-session.md`; `npm run scan -- <transcript>` searches a saved transcript for every vault value.

## How it is built

```
 what the model reads         |  the broker process: the only place with the key and the values
                              |
 Claude Code -- MCP (stdio) --+--> control API --> broker --> service recipe --> provider API
   sees only names,           |                      |-----> vault (encrypted file or KDBX)
   vault:// references,       |                      |-----> audit log (no values)
   statuses, redacted logs    |                      '-----> process target: starts the application
                              |                                     |  with local stand-ins
 application (shop) ----------+--> gateway /out/<service>  swaps the stand-in for the real token --> provider
   holds stand-ins only  <----+--- gateway /in/<target>/<service>  verifies the real signature, re-signs  <-- provider
```

- **Broker daemon** (`src/daemon.mjs`): started by the owner, who types the master password. The vault key exists only in this process's memory; no key is written to disk.
- **MCP server** (`src/mcp/`): a thin stdio client of the broker's control API. Eight tools: `preflight`, `describe_service`, `register`, `provision`, `list_secrets`, `deliver`, `target_status`, `revoke`. Stdout carries protocol only. The control API offers the same eight tools and nothing that returns a value.
- **Gateway** (`src/broker/gateway.mjs`): the application uses secrets without holding them. Outbound requests carry a stand-in that the gateway replaces with the real credential; provider webhooks are verified with the real signing secret and signed again with a stand-in before they are forwarded.
- **Three extension points**, each a small interface, chosen by configuration:
  - *service recipe*: how to register, which secret kinds exist, the maximum scopes, how to inject a credential and verify a signature, how to revoke. Recipes are modules listed in the owner's configuration and pinned by SHA-256. A recipe may also declare human-only steps that gate scopes. Today: AcmePay and AcmeMail (`demo/recipes/`), two differently shaped local providers, and two real services on the internet, ntfy.sh and mail.tm.
  - *vault*: `get`, `set`, `list`, `delete`. Today: Blindfold's own encrypted file (AES-256-GCM, scrypt) and KeePass KDBX 4; an in-memory vault is used by the tests. A third-party adapter is a module named in the configuration and pinned by SHA-256; `npm run check-vault` runs the adapter contract against any module (`docs/adding-a-vault.md`).
  - *delivery target*: who may use values. Today: a declared process, in `proxy` mode (stand-ins, default) or `direct` mode (real values).
- **Owner configuration** lives in the Blindfold home (`~/.blindfold`, or `BLINDFOLD_HOME`), outside the agent's workspace: recipes, provider URLs, declared targets, the identity, the list of services the agent may register with.
- **Local demonstration** (`demo/`): AcmeID (identity provider, OpenID Connect authorization code flow with PKCE), AcmePay (payment provider: sign-up through AcmeID, scoped API keys, HMAC-signed webhooks, revocation), AcmeMail (e-mail provider: its own key header, webhooks signed with HMAC-SHA512), a shop application. They speak the real protocols; they are local so that reviewers need no accounts.
- **The model** only decides which tools to call. Everything that touches a value is plain code.

Deliberately left out: real providers that need a browser to sign up, a generic "run any command with a secret" tool, password managers driven through their command-line clients (their unlocked session is usable by any process of the same user), KYC and payment cards, remote servers and CI as delivery targets.

## Decisions

| Decision | Why | Alternative rejected |
|---|---|---|
| JavaScript (ESM), no build step, Node 20+ | Reviewers need only Node; nothing to compile | Rust or TypeScript: a toolchain and a build before the first run |
| Pure-JavaScript dependencies only | Runs after `npm install --ignore-scripts`, no native modules | Native crypto or keychain bindings: platform-specific |
| References, not values, in every tool result | The value never enters the model context | Output filtering alone: misses encoded or partial values |
| The key only in the memory of a broker process | Nothing on disk opens the vault; `cat` of any file gives nothing | A session key file: one command away from the agent's shell |
| The application gets stand-ins behind a gateway | Its environment, `ps`, logs and any code added to it hold nothing usable elsewhere | Real values in the environment: readable by the same user and by the application's own code |
| Delivery only to targets the owner declared | The agent cannot choose a command that receives a secret | A `run <command>` tool: relies on output sanitising |
| Registration only with services on the owner's list | An injected instruction cannot make the agent sign up anywhere | Register anywhere: no answer to "who authorised this account?" |
| Sign-up through an identity provider (OIDC) for the local services | No password to invent, no e-mail confirmation, a standard protocol. The two real services (ntfy.sh, mail.tm) have no such sign-up, so their recipes use the account API with a generated password kept in the vault | E-mail and password forms in a browser: need an inbox and hit captchas |
| Scopes are capped by the recipe | The agent cannot mint a wider token than the owner allowed | Trusting the agent's request |
| Recipes pinned by hash | A recipe runs inside the broker and sees values | Loading whatever file is at the path |
| Vault adapters in-process: own file and KDBX | Work the same on Windows, macOS and Linux, need no account | OS keychains (platform-specific); password-manager CLIs (session shared with every same-user process) |

## Step-by-step check

Preparation: Node 20 or newer; `npm install` in the `Everyday` folder.

1. `npm run demo` → exit code 0; the output shows "no key file exists", the shop refusing checkout before delivery (503), references in every tool result, `mode:"proxy"`, an order that becomes `paid`, a forged webhook rejected (400) by the shop and by the gateway, a refused delivery that leaves the running shop intact, the real token accepted by the provider before `revoke` and refused after it (401), `Leak scan: 7 values x 8 surfaces ... 0 found`, `planted base64 leak -> caught`, and a final `PASS` line.
2. `BLINDFOLD_VAULT=kdbx npm run demo` → the same, with "Vault: KeePass (KDBX) file". `BLINDFOLD_VAULT_MODULE=demo/vault-plugins/example-vault.mjs npm run demo` → the same on a third-party vault adapter loaded as a pinned plug-in.
3. `npm test` → 43 tests pass. `npm run attack` → `PASS: 17 attempts, 0 exposed a secret value`. `npm run check-vault -- src/vault/kdbx-vault.mjs` → ten checks ok.
4. Call a tool without a running broker → `broker_not_running` with a hint, not a stack trace; without setup → `not_set_up`.
5. `npm run report` after a session → one page of what was done in the owner's name, from the audit log, without values; with no log it says so and exits with 0.
6. With Claude Code: `npm run setup`, `npm run services` in a second terminal, then ask "Connect AcmePay payments and AcmeMail receipts to the shop. Prove that a test order gets paid and that its receipt is delivered." → the session ends with a paid order, a delivered receipt and no question to the human.

Real providers: `npm run demo:real` (needs internet) runs register, provision, deliver, use through the gateway, revoke and the leak scan against ntfy.sh, a real service with API sign-up → `PASS on a real service` (`npm run demo:real:mailtm` does the same against mail.tm). Sign-up on most real services needs a browser and a consent screen and often a captcha; Blindfold does not bypass captchas, and for those the mechanism is demonstrated on local services. A KDBX file written by Blindfold was opened in a KeePass client (OneKeePass on macOS) by the owner during the event.

## What is and is not protected

- Protected: tool results, error messages, the audit log, application logs returned to the agent, files in the workspace, the application's environment (stand-ins only), every file in the Blindfold home (no key on disk).
- Not protected: a same-user process that attaches a debugger to the broker and reads its memory; the provider calls an application can make through the gateway while it runs (its granted capability, audited, ended by `revoke`); Blindfold's own source when it sits inside the agent's workspace. Full isolation needs the broker under another OS user or on another machine; the design allows it, because the MCP server reaches the broker over a TCP port.
