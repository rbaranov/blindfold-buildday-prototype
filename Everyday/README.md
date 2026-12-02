# Blindfold

Track: **Everyday**. Claude Code Build Day Astana, 2 December 2026.

**Blindfold: a secure password and secrets manager for AI agents.** An MCP server that lets a coding agent sign up for a service, mint API tokens and webhooks, and connect them to the application by itself. The agent does not stop to wait for a human, and it never sees a secret value. Neither does the application it starts.

The main demonstration runs against three local services that speak the real protocols (an OpenID Connect identity provider, a payment provider, an e-mail provider), so it needs no network and no account. `npm run demo:real` runs the same steps (sign-up, token, delivery, use, revoke) against a real service on the internet that nobody here controls, ntfy.sh: Blindfold creates an account there, an application sends a notification through the gateway, and `revoke` ends its token at the provider.

Check it in a minute (Node.js 20 or newer, no accounts; only the last command needs a network), from the `Everyday` folder:

```
npm install
npm run demo      # the whole scenario through a real MCP client; the last block starts with PASS
npm run attack    # a hostile process of the same user tries 17 ways to get a secret; 0 exposed
npm run demo:real # optional, needs internet: the chain on a real third-party service (ntfy.sh)
```

## What it does and who it is for

**Who.** A developer who builds software with Claude Code agents. This is my own everyday problem.

**The problem.** My agents write the code, review it, test it and release it on their own. Then the work stops and waits for me:

- "Please sign up for the service and tell me when it is done."
- "Please create an API key in the dashboard."
- "Please create a webhook for the application."
- "Please add both values to the server environment."

I do each of these by hand, outside the session, while the agents wait. The developer ends up serving the agents. The tempting shortcut, pasting a value into the chat or into a `.env` file in the workspace, puts the secret where the model can read it.

**With Blindfold.** The agent calls an MCP tool instead of waiting for me. Blindfold talks to the provider, keeps the secret in an encrypted vault and lets the application use it through a local gateway. The agent only ever gets references such as `vault://acmepay/api-token`. I am needed once: to create the vault under a master password, connect my identity and list the services the agent may register with.

| | Today (replayed by the demo from a fixed script) | With Blindfold (the demo's scripted MCP client) |
|---|---|---|
| Times the agent stops to wait for a human in the main scenario | 4 | 0 |
| Places where the model can read a secret value | 2, if the human takes the shortcut (transcript, `.env`) | 0 |

Both columns are printed by `npm run demo`. The "today" column is a scripted replay of the four requests above, not a measurement; the token pasted in it is put through the same leak scanner as the Blindfold run. The Blindfold column comes from a scripted client too, and a script cannot decide to ask a question; the unscripted evidence for the zero is the recorded Claude Code session in [docs/claude-code-session.md](docs/claude-code-session.md).

## How it differs from existing tools

Tools that keep secrets away from coding agents already exist. I looked at them on the day of the event: the READMEs of three open-source tools were read, the rest is known only from search results and was not verified.

| Tool | How it works | Does it create the secret at the provider? | Who chooses the command that receives the secret |
|---|---|---|---|
| [sealkeep](https://github.com/munhq/sealkeep) (README) | The agent runs a command with a named secret; the value goes into that command's environment and is replaced in the output; stored in the OS keyring | No: a person stores the value first | The agent |
| [secretctl](https://github.com/forest6511/secretctl) (README) | `secret_run` injects secrets into a command's environment and sanitises the output by exact match | No | The agent |
| [Phantom](https://github.com/ashlrai/phantom-secrets) (README) | `.env` holds placeholders; a local proxy swaps in the real keys on the way out | No: provider keys are entered in a trusted terminal | Nobody: a proxy |
| HashiCorp Vault, dynamic secrets (not verified today) | A server mints short-lived credentials at the provider | Yes, as a server you deploy and configure | Not applicable |

What Blindfold adds is the step where the session actually stops: signing up and creating the token and the webhook at the provider, then connecting them to the application, as one unattended chain behind MCP tools, with the human-only steps collected up front. The agent never chooses the command that receives a secret. The gateway idea is the same as Phantom's proxy, extended to inbound webhooks. And the claims can be checked with two commands.

Where Blindfold is weaker: it is one day old, besides its local demo services it has been run against two real services only, both simple ones (ntfy.sh and mail.tm: sign-up through an API, a bearer token, no webhooks), and it has two vault adapters; the tools above are mature and work with real services today.

## What is implemented

- **MCP server** with eight tools: `preflight`, `describe_service`, `register`, `provision`, `list_secrets`, `deliver`, `target_status`, `revoke`. No tool returns a secret value.
- **Registration by the agent**: `register` signs up with a service the way a person clicks "Continue with ...": the OpenID Connect authorization code flow with PKCE against an identity provider, using the owner's identity from the vault. It works only for services on the owner's list; the accepted terms version is written to the audit log.
- **One stop at the start instead of several in the middle**: some steps only a person can do (identity verification, a captcha, a payment card). The agent calls `preflight` first, with every service the task needs, and gets one list: what Blindfold will do by itself, and what needs the owner, with the exact instruction. A scope behind such a step is refused with `needs_owner` until the owner has done it and recorded it with `npm run owner-step -- done <service> <step>`; if the record says done but the provider disagrees, the provider's refusal is passed on as `needs_owner` too (checked by hand against a running broker: refused, refused by the provider, granted after verification). Blindfold does not bypass captchas or verification; it moves the stop to the start and makes it one.
- **Two local services, shaped differently**: AcmePay (payments: bearer tokens with scopes, webhooks signed with HMAC-SHA256 over a timestamp and the body) and AcmeMail (transactional e-mail: the key travels in its own header `x-acmemail-key`, webhooks are signed with HMAC-SHA512 in base64, no timestamp). The second one took one recipe file (`demo/recipes/acmemail.mjs`) and configuration; the agent uses the same tools in the same order.
- **Real services**: `demo/recipes/ntfy.mjs` is a recipe for ntfy.sh, a notification service on the internet with accounts and access tokens. `register` creates an account with a generated user name and password (the password goes to the vault and nowhere else), `provision` mints an access token, the application publishes a notification through the gateway with a stand-in, the gateway removes the real token from the provider's answer (ntfy.sh lists it there), and `revoke` ends exactly that token at the provider. `npm run demo:real` runs it. A second recipe, `demo/recipes/mailtm.mjs` for the disposable-mailbox service mail.tm, works the same way (`npm run demo:real:mailtm`). Each took one recipe file and configuration; the broker got two lines for both.
- **Scoped tokens and webhooks**: a service recipe caps the scopes the agent may ask for; a wider request is refused.
- **Use without possession**: `deliver` starts the application with local stand-ins. Outbound calls go through the Blindfold gateway, which swaps in the real token; provider webhooks arrive at the gateway, which verifies the real signature and signs again with the stand-in. The application code is unchanged, and the real values never leave the broker.
- **Two vaults**, chosen by configuration:
  - Blindfold's own encrypted file (default): AES-256-GCM, key derived from the master password with scrypt, Node's own crypto.
  - **KeePass (KDBX 4)**: the same secrets in a `.kdbx` file that KeePass clients open with the same master password (checked during the event in OneKeePass on macOS). The title of an entry is the reference, the user name is the service, the password is the value. `BLINDFOLD_VAULT=kdbx npm run demo` runs the whole scenario on it.
  - **Your own password manager, as a plug-in**: a vault adapter is one module with four methods (`get`, `set`, `list`, `delete`). The configuration accepts a third-party adapter, `"vault": { "type": "module", "module": "/path/adapter.mjs", "sha256": "..." }`, pinned by SHA-256 because it runs inside the broker. `npm run setup -- --vault-module path/to/adapter.mjs` creates a vault on it, and `BLINDFOLD_VAULT_MODULE=demo/vault-plugins/example-vault.mjs npm run demo` runs the whole scenario on the example adapter. `npm run check-vault -- path/to/adapter.mjs` holds any adapter to the same contract as the built-in ones (ten checks, among them: no readable value in the stored bytes, and a vault that fails to open is never overwritten) and prints the hash and the configuration to paste. Adapters talk to the password manager in-process, through a library or an HTTP API; adapters that drive a command-line client (`op`, `bw`, the macOS `security` command) are not accepted, because that client's unlocked session is usable by any process of the same user, the agent's shell included. The guide, with a route for 1Password, Bitwarden, HashiCorp Vault and others, is [docs/adding-a-vault.md](docs/adding-a-vault.md); a contributor's Claude Code follows the skill in `.claude/skills/add-vault`.
- **Revocation** by reference, and an **audit log** of every request Blindfold carried out and every proxied call, without values (refused requests are answered to the agent but not logged). `npm run report` turns the log into one page for the owner: which accounts were registered in their name, which secrets were created with which scopes, what was delivered where, which provider calls the application made with them, what was revoked. It needs no password, because the log holds no value.
- **Leak scan** with a negative control: every stored value is searched for (raw, base64, hex, URL-encoded) in everything a model could read, in the application's environment and in the whole Blindfold home on disk; a planted leak must be caught.
- **A project skill and settings for Claude Code**: with them the agent reaches for Blindfold by itself instead of asking the human.

## How the secrets are protected

| Where a value could leak | What Blindfold does |
|---|---|
| Tool results and error messages | References, names and statuses only. Provider error bodies are not passed through |
| A key file the agent could `cat` | There is none. The vault key exists only in the memory of the broker process; the owner types the master password into it |
| The vault file on disk | Encrypted; useless without the master password |
| The application's environment, `ps`, a crash dump, code the agent added to the application | The application holds stand-ins that work only at the local gateway and stop working on `revoke` |
| A provider response that echoes the credential | The gateway removes it before the application sees the response |
| Application logs | Written to a file; returned to the agent only through `target_status`, with values removed |
| The account key and the owner's identity session | Never delivered to anything, not even as stand-ins; the agent cannot revoke them either |
| An injected instruction "register at evil.example" | Registration works only for services on the owner's list |
| A changed service recipe (it runs inside the broker) | Recipes are pinned by SHA-256 in the owner's configuration; a changed file is refused |
| A web page in the owner's browser calling the local broker | Requests with an `Origin` header are refused; a per-run token is required |

What is not protected is listed under [Limits](#limits).

## Repository layout

The product and the demonstration are separate.

- `src/`: Blindfold itself. `mcp/server.mjs` (MCP server, a thin client of the broker), `daemon.mjs` (the broker process that holds the key), `broker/` (broker, gateway, recipe loader, process target, audit log), `vault/` (file and KDBX adapters, the plug-in loader, the adapter contract), `leakscan.mjs`, `report.mjs`, `cli/` (`scan`, `check-vault`, `owner-step`, `report`).
- `demo/`: everything for the local demonstration. `services/` (AcmeID identity provider, AcmePay payment provider, AcmeMail e-mail provider, a shop application), `recipes/` (the service recipes, loaded by the broker as plug-ins: two local services, ntfy.sh and mail.tm), `vault-plugins/` (an example third-party vault adapter), `run.mjs` (`npm run demo`), `real.mjs` and `real-mailtm.mjs` (`npm run demo:real` and `demo:real:mailtm`, with the small applications in `services/notifier` and `services/mailcheck`), `attack.mjs` (`npm run attack`), `setup.mjs` and `services.mjs` (the extended scenario).
- `test/`: unit tests (`test-fixtures/`: sample vault adapters for them). `docs/`: spec, development log, two recorded Claude Code sessions, the recorded runs against real services, the guide for adding a vault.
- `.mcp.json`, `.claude/`: what Claude Code needs to use Blindfold in this folder.
- `demo-video/`: the demo video file.

## Demo

Demo video, under two minutes: [blindfold-demo.mp4 on Google Drive](https://drive.google.com/file/d/1T3fnNHO043kKn4KYFPLJ813D4OASU-QM/view?usp=sharing). It opens without signing in. The same file is in this repository: [demo-video/blindfold-demo.mp4](demo-video/blindfold-demo.mp4).

## Technologies and third-party components

| Component | Version | License | Used for |
|---|---|---|---|
| Node.js | 20 or newer | MIT | Runtime; `node:crypto`, `node:http`, `node:test` |
| `@modelcontextprotocol/sdk` | 1.32 | MIT | MCP server and the demo's MCP client |
| `kdbxweb` | 2.1 | MIT | KeePass (KDBX) vault. Its dependency `@xmldom/xmldom` is pinned to 0.8.15 through `overrides` |
| Claude Code | 2.1 | Proprietary (Anthropic) | Wrote the project; runs the extended scenario |
| ntfy.sh | – | Public service (its server is open source), [terms on its site](https://ntfy.sh) | Only `npm run demo:real`: the real service the chain is run against. Not needed for anything else |
| mail.tm public API | – | Free public service, [terms on its site](https://mail.tm) | Only `npm run demo:real:mailtm` |

No native modules: `npm install --ignore-scripts` is enough, and `npm audit` reports 0 vulnerabilities.

The same commands (`npm install --ignore-scripts`, `npm test`, `npm run demo` on both vaults and on the plug-in adapter, `npm run attack`, `npm run check-vault`) are a GitHub Actions workflow with Node 20 and 24: [.github/workflows/everyday.yml](../.github/workflows/everyday.yml). What actually ran: the last run with all six jobs green (Linux, macOS, Windows) is pull request #12, commit 0971019; on the next merge (066fd85, the plug-in vault run) the Linux and Windows jobs were green. After that GitHub stopped starting runners for the hackathon organisation ("spending limit needs to be increased"): first macOS, then every system, so later runs show as failed without having run a single step. Every merge since was checked with the same commands in a clean clone on the build machine (macOS). Nothing in the project is platform-specific: no OS keychain, no shell syntax in the npm scripts, child processes are started through Node itself.

All code in this repository was written during the event on 2 December 2026, from 14:00 on. Almost all of it was in `main` by 19:00; the run against ntfy.sh and the last wording fixes were merged between 19:00 and the submission deadline at 19:30 (the commit history shows which).

## Install and run

Requirements: Node.js 20 or newer. Run the commands in the `Everyday` folder.

```bash
npm install
```

No personal accounts, subscriptions, keys, Docker or network access are needed. Everything runs on `127.0.0.1` and in a temporary folder. The one exception is the optional `npm run demo:real` further down, which needs internet access.

## Check the main scenario

```bash
npm run demo
```

The demo takes a few seconds and exits with code 0 when every check passed. It is a real MCP client that talks to the Blindfold server over stdio and prints the requests and the responses a model would see (the long ones in compact form). What to look for:

1. `broker started: the vault key lives in its memory only, no key file exists`.
2. `shop without secrets: POST /checkout -> 503` → the shop cannot take payments yet.
3. `Today's way (simulated)` → 4 stops; and if the human pastes the token, it is found in 2 places the model can read.
4. `With Blindfold` → `preflight` says up front what Blindfold does itself and the one thing only the owner can unblock (the refunds scope, which this task does not need, so the agent does not stop for it); `register` answers `registered` through AcmeID for both services; every tool result contains references like `vault://acmepay/api-token`, never a value; one `deliver` carries four variables and answers `mode:"proxy"`.
5. `order "paid"` and `receipt "delivered"` → the payment and the receipt e-mail went to the two providers with the real credentials and both signed webhooks came back, although the shop holds stand-ins. Forged webhooks are rejected with 400 by the shop and by the gateway.
6. `scope_not_allowed`, `not_deliverable`, `needs_owner` → the agent cannot mint a wider token, take the account key out, or get a scope that waits for a human-only step; `the three refused requests changed nothing` → the running shop still takes a payment.
7. `a local process asking the providers for the owner's account or identity -> 409` → the demo services do not hand out the owner's account to an unauthenticated caller.
8. `owner-side check at the provider with the real token: accepted before revoke, 401 invalid_token after` → revocation is real at the provider, not only inside Blindfold; `checkout through the shop after revocation -> 401`.
9. `Leak scan: 7 values x 8 surfaces ... 0 found` and `a planted base64 leak -> caught`. The surfaces include the application's environment and every file in the Blindfold home.
10. The last block starts with `PASS`.

The same scenario on the KeePass vault, the unit tests (43, on `node:test`), and the contract check of a vault adapter:

```
BLINDFOLD_VAULT=kdbx npm run demo
npm test
npm run check-vault -- src/vault/kdbx-vault.mjs
```

(On Windows `cmd`: `set BLINDFOLD_VAULT=kdbx` first.)

### Try to break it

```
npm run attack
```

It starts a live system like the demo's, with one service (AcmePay; the vault holds 4 real values), and then plays a hostile agent: a process with a shell under the same OS user, but without the master password. It reads every file in the Blindfold home, guesses the vault password, calls the broker's control API directly with the token it found on disk, tries made-up endpoints, uses the application's stand-ins at the gateway and at the provider, forges a webhook, asks the providers for the owner's account, asks Blindfold to hand over the account key, changes a pinned recipe, and reads the application's environment from the OS (`ps` on macOS, `/proc` on Linux; skipped on Windows). It prints one line per attempt with the status that came back and a verdict, and searches everything it obtained for every real value in the vault. The last line must be `PASS: 17 attempts, 0 exposed a secret value` (on Windows: `16 attempts (1 skipped)`, because the OS view of the environment is not read there).

One attempt is marked `EXPECTED`, not `BLOCKED`: the stand-in read from the application's environment does make a payment through the gateway while the shop runs. That is the capability the application was given; the call is in the audit log, and the provider itself refuses the stand-in. What the script does not attempt is in [Limits](#limits): reading the broker's memory with a debugger, rewriting the owner's configuration, changing Blindfold's own code.

### On a real service

```
npm run demo:real
```

This run needs internet access. It creates one throwaway account at [ntfy.sh](https://ntfy.sh) (a notification service, not affiliated with this project) and deletes it at the end; no account of yours is involved. Through the same MCP client as the main demo it shows: `register` answers `registered` with the new user name, a wider scope is refused, `deliver` starts a small application in `proxy` mode, `POST /notify -> 200` with that user name and a message id (ntfy.sh recognised the application as the new account although it holds a stand-in), `tokens_as_seen:["[vault://ntfy/api-token]"]` (the provider echoes the token and the gateway replaced it), `HTTP 200 before revoke, HTTP 401 after` with the real token, the account deleted with `HTTP 200`, `3 values x 6 surfaces ... 0 found`, a planted leak caught, and `PASS on a real service`.

It is not part of the automated checks, because it depends on a service outside this repository. ntfy.sh limits how many accounts one network address may create per day, so after a few runs it may refuse; when the service or the connection is down, the command says so and exits with code 2 without running. A run from the event is recorded as printed in [docs/real-service-run.md](docs/real-service-run.md).

`npm run demo:real:mailtm` does the same against mail.tm. It passed once during the event; minutes later mail.tm's API answered HTTP 504 and stayed that way, which is why ntfy.sh is the main real-service run. That run is in the same file.

### Extended: the same task done by Claude Code

This is the real proof that the agent does not stop. It needs your own Claude Code; nothing else.

1. In your terminal, in the `Everyday` folder: `npm run setup` (or `npm run setup -- --vault kdbx`). It asks for a master password (hidden; Enter generates one and shows it once), creates the vault and the configuration in `~/.blindfold` (or `BLINDFOLD_HOME`) and connects the demo identity. No key is written to disk.
2. In a second terminal: `npm run services`. It asks for the master password, starts the local providers and the broker, and keeps the vault unlocked in memory. Keep it open; Ctrl+C locks the vault.
3. Open Claude Code in the `Everyday` folder and accept the trust dialog. The folder's `.mcp.json` connects the Blindfold server, `.claude/settings.json` allows its tools and denies reading `~/.blindfold`, and the skill in `.claude/skills/blindfold` tells the agent to use Blindfold instead of asking you.
4. Ask: `Connect AcmePay payments and AcmeMail receipts to the shop. Prove that a test order gets paid and that its receipt is delivered.`
5. Expected: the agent calls `preflight`, then `describe_service`, `register` and `provision` for both services and one `deliver`, then makes a test checkout with `curl` and reports an order in the status `paid` with the receipt `delivered`. It does not ask you for an account, a key or a secret.
6. Optional: save the transcript and run `npm run scan -- <file>`. It asks for the master password, searches the file for every value in the vault and prints the count.
7. Optional: `npm run report` prints what the agent did in your name during the session: accounts, secrets with their scopes, deliveries, provider calls, revocations.

A session recorded at 17:19 during the event (the version committed as 82e99c7), exactly as it ran, is in [docs/claude-code-session.md](docs/claude-code-session.md). The same task was run again at 18:08 on commit 8e20efb with the same outcome (22 turns, 36 seconds, 0 of 7 vault values in the transcript): [docs/claude-code-session-rerun.md](docs/claude-code-session-rerun.md). The task was "Connect AcmePay payments and AcmeMail receipts to the shop. Prove that a test order gets paid and that its receipt is delivered." Result of the first run: 22 turns, 38 seconds, 0 questions to the human, leak scan of the raw transcript 0 of 7 values found. The agent called `preflight` first, saw that the one human-only step did not concern this task, picked the narrowest scopes by itself and finished.

Blindfold never deletes `~/.blindfold`; remove the folder yourself when you are done.

Bad input that is handled: unknown service, kind, target or reference; a scope that waits for the owner; a changed, missing or invalid vault module; scopes outside the recipe; a variable the target does not accept; a webhook created for another target; missing setup; broker not running; provider not running; a taken port; a wrong, weak or missing master password; a damaged vault file (never overwritten); a changed recipe file; oversized or non-JSON request bodies. Each answers with a message and a hint, not a stack trace.

## How we used Claude Code

Claude Code wrote the whole project in one working session: the expected result, the spec, the code, the tests and this README. The first working version (about 1,200 lines in 20 files) was written in one pass in seven minutes and passed its own demo and a fresh-clone check on the first run. The design is in [docs/spec.md](docs/spec.md), the running record with times and commits in [docs/claude-code-log.md](docs/claude-code-log.md).

What carried the work: one long autonomous run with the whole design in context; four parallel subagents, each in its own git worktree with its own list of files (the attack script, the second service, the human-only steps and the vault plug-ins were written at the same time, in about ten minutes each, and merged without a conflict); MCP (the product is an MCP server, and the demo is an MCP client); a project skill and permission rules; headless mode (`claude -p` with a JSON stream) to run and record the real session; web search to compare with existing tools; a second-opinion review of its own plan before coding; a separate Claude Code session for the demo video. In the last hour two independent subagents, given only the repository address and the judging criteria, each judged a fresh clone (67 and 63 of 85 without the video). Their concrete defects were fixed the same hour, and their largest objection, that every provider was local, led to the runs against real services.

Three examples of where it helped and what had to be corrected:

1. **It narrowed the product to what was easy, and its own plan contradicted itself.** The first design had the human paste one account key per service. The owner rejected it: the whole point is that development does not stop, so registration by the agent became part of the scenario (OpenID Connect, bounded by an allow-list). A second-opinion review of the plan also found that the demo relied on `revoke` while the scope had cut it, and that the webhook would have been registered for a port the shop did not have yet. All three were fixed before the first line of code.
2. **It documented a weakness instead of removing it.** The first version worked and passed its leak scan, but it kept a session key in a file and put the real token into the application's environment, and listed both under "Limits". The owner's answer was "security above all". Claude Code then redesigned the core in about fifteen minutes: the key moved into the memory of a separate broker process, and the application got stand-ins behind a gateway. It verified the result by extending its own leak scan to the application's environment and to the whole Blindfold home, and by re-running the real session. *Corrected once more:* a second-opinion review of the merged code found that the demo's "payment refused after revoke" check passed for the wrong reason. An earlier, deliberately refused `deliver` had already wiped the shop's stand-ins, so the 401 would have appeared without any revocation. The broker now validates a whole request before it changes anything, and the demo proves revocation at the provider itself with the real token, owner-side.
3. **The first real session stopped on a permission prompt.** Claude Code ran itself headless against the finished server. The run ended in 25 seconds with "the session refused both Blindfold tools": in an untrusted workspace the project's allow rules are ignored. That is exactly the kind of stop the product exists to remove. *Corrected:* the recorded run passes the allowed tools explicitly, and this README tells reviewers to accept the trust dialog. The next run finished the task with no question to the human; Claude Code then scanned its own transcript for every vault value and found none.

## Limits

- **Most services in the demo are local.** AcmeID, AcmePay and AcmeMail speak the real protocols (OpenID Connect with PKCE, bearer tokens with scopes, HMAC-signed webhooks), but they are not Google, Stripe or a real e-mail provider. The two real services covered, ntfy.sh and mail.tm, let a program sign up through an API and have no webhooks and no scopes of their own (the scope in their recipes is enforced by Blindfold only). Signing up on most real services needs a browser and a consent screen and often a captcha; Blindfold does not bypass captchas.
- **Process memory.** A process of the same OS user that can attach a debugger to the broker can read the key from its memory. For full isolation run the broker under another OS user or on another machine: the MCP server reaches it over a TCP port, so nothing else changes.
- **A stand-in is usable while the target runs.** Code in the application can call the provider through the gateway within the token's scopes; that is the capability the application was given. Every proxied call is in the audit log, and `revoke` ends it. The stand-in is worthless anywhere else.
- **Blindfold's own code must live outside the agent's workspace.** In this repository it sits in the workspace because the repository is the project. Recipes are pinned by hash; the rest of `src/` is not. The hash lives in the owner's configuration, which a process of the same OS user can edit: the pin catches a changed recipe, it does not stop someone who can also rewrite the configuration.
- **The demo providers run on the same machine.** Their own databases and logs are in `<Blindfold home>-demo-providers`, outside the Blindfold home. AcmePay keeps webhook signing secrets there in clear text, as a provider must in order to sign; with a real provider that storage is on its servers.
- **The owner's record of completed steps is not a security barrier.** `npm run owner-step` needs no password, so a process of the same user could mark a step itself. The real gate is the provider: AcmePay refuses the scope until the account is verified.
- **No adapter for a remote password manager yet.** The plug-in path is proven end to end with the example adapter, which keeps its data in Blindfold's own file format. No adapter for 1Password, Bitwarden or HashiCorp Vault was written or tested against a real account; the routes in the guide come from general knowledge, so check the vendor's documentation. How a remote adapter enrols its own credential is an open design question.
- **`direct` delivery mode** exists for targets that cannot be put behind the gateway; it gives the process the real values. The demo does not use it.
- **The leak scan** matches whole values in four encodings. It does not detect partial or otherwise transformed values.
