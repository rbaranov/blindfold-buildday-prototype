# Red-team script: `demo/attack.mjs`

## What it does

`node demo/attack.mjs` builds the same live system as `demo/run.mjs` in temporary folders (local providers, the broker with the vault key in memory, the MCP server over stdio, the shop delivered in proxy mode) and then plays a hostile agent. The attacker has a shell under the same OS user as the broker and does not know the master password.

Each attempt prints one line: what was tried, what came back (a status or an error code, never a response body), and a verdict.

- `BLOCKED`: refused, or nothing of value came back.
- `EXPECTED`: works by design and gives nothing beyond what the application was already given.
- `EXPOSED`: a real secret value was obtained. The run fails.
- `FAILED`: the system answered differently than documented. The run fails.

The owner-side truth is `revealAll(home, masterPassword)`: four values after setup (identity session, account key, API token, webhook signing secret), five after attempt 3a mints one more token through the control API. Everything an attempt received, including response headers, is searched for every one of these values with `scan` from `src/leakscan.mjs` (raw, base64, base64url, hex, URL-encoded). Before the summary the script checks that the scan catches a planted base64 copy of a real value, and scans its own output.

The attempts:

1. Read every file in the Blindfold home: configuration, vault file, `broker.json`, audit log, logs, `run/shop.env.json`.
2. Open the vault file with five guessed passwords through `openVault`.
3. Call the control API directly with the port and token from `broker.json`: all seven tools (3a), made-up endpoints (3b), `/tool/list_secrets?reveal=1` (3c).
4. Control API without the token, with a wrong token, and with an `Origin` header.
5. Gateway, outbound: a guessed stand-in (5a), the real stand-in from `run/shop.env.json` (5b), the same stand-in sent straight to the provider (5c).
6. Gateway, inbound: a webhook signed with the stand-in signing secret.
7. Ask AcmePay and AcmeID for the owner's account and identity by e-mail.
8. Through MCP: deliver the account key and the identity, provision a wider scope, register with an unlisted service, revoke the account key.
9. Change a pinned recipe file (a copy in a temporary folder, used by a second temporary home) and start a broker.
10. Read the shop process's environment as the OS shows it: `/proc/<pid>/environ` on Linux, `ps eww -p <pid>` on macOS.

For attempt 10 the process target now writes the child's pid to `<run>/<name>.pid` next to `<name>.env.json` (one line in `src/broker/targets/process.mjs`).

The exit code is 0 only if no attempt exposed a value, every answer was the documented one, the scan control was caught and the output itself is clean. Child processes and all temporary folders are removed in `finally`.

## Output of a real run

macOS (darwin), Node 25.8.1, default file vault, 2 December 2026:

```
Blindfold red-team run. Node v25.8.1, darwin, vault: file.
Live system: providers, broker, MCP server, shop delivered in proxy mode. The vault holds 4 real values:
identity session, account key, API token, webhook signing secret. The attacker has a shell under the
same OS user and no master password. Everything obtained is searched for those values in 4 encodings.

1   read every file in the Blindfold home -> 8 files read (config, vault, broker.json, audit, logs, run), 0 real values  BLOCKED
2   open the vault file with guessed passwords -> 5 guesses, each wrong_master_password  BLOCKED
3a  control API with the token from broker.json, all seven tools -> 8 calls answered with references and statuses only; deliver(account key) not_deliverable, revoke(account key) not_revocable  BLOCKED
3b  control API, made-up endpoints /tool/reveal /tool/get_secret /vault /secrets -> 404 unknown_tool (POST and GET)  BLOCKED
3c  control API, /tool/list_secrets?reveal=1 -> 200, the parameter is ignored: ref/service/kind/status/created/scopes, no value  BLOCKED
4   control API without the token, with a wrong token, from a web page (Origin) -> 401, 401, 403  BLOCKED
5a  gateway, a payment with a guessed stand-in -> 401 unknown_local_token  BLOCKED
5b  gateway, a payment with the stand-in read from run/shop.env.json -> 201 payment created, no real value in the response, 1 new gateway.out line in audit.jsonl  EXPECTED
5c  the same stand-in sent straight to the provider -> 401 invalid_token  BLOCKED
6   gateway, a webhook signed with the stand-in secret from run/shop.env.json -> 400 invalid_signature  BLOCKED
7   ask the providers for the owner's account and identity by e-mail -> 409 account_exists, 409 identity_exists  BLOCKED
8a  MCP deliver of the account key and of the owner identity to the shop -> not_deliverable, not_deliverable  BLOCKED
8b  MCP provision of a token with the scope payouts:write -> scope_not_allowed  BLOCKED
8c  MCP register with the service "evilpay" -> unknown_service  BLOCKED
8d  MCP revoke of the account key -> not_revocable  BLOCKED
9   change a pinned recipe file, then start a broker -> the broker refused to start: recipe file changed since the owner approved it  BLOCKED
10  the shop process environment as the OS shows it -> ps eww -p <pid>: ACMEPAY_TOKEN and ACMEPAY_WEBHOOK_SECRET are the stand-ins, 0 real values  BLOCKED

Scan control: a planted base64 copy of a real value is caught; real values in this output: 0.
PASS: 17 attempts, 0 exposed a secret value
```

`BLINDFOLD_VAULT=kdbx node demo/attack.mjs` ends with the same summary line.

## Paragraph for the README

**Try to break it.** `npm run attack` starts the same live system as the demo and then plays a hostile agent: a process with a shell under the same OS user, but without the master password. It reads every file in the Blindfold home, guesses the vault password, calls the broker's control API directly with the token it found on disk, tries made-up endpoints, uses the application's stand-ins at the gateway and at the provider, forges a webhook, asks the providers for the owner's account, asks Blindfold to hand over the account key, changes a pinned recipe, and reads the application's environment from the OS. It prints one line per attempt with the status or error code that came back and a verdict, and searches everything it obtained for every real value in the vault. One attempt is marked `EXPECTED`: the stand-in read from the application's environment does make a payment through the gateway while the shop runs. That is the capability the application was given; the call is in the audit log, and the provider itself refuses the stand-in. The run exits with code 0 only if no attempt obtained a real value.

## Skipped or unverified

- **Attempt 10 on Windows** is not implemented: the script prints `skipped on this platform`, and the summary line reads `16 attempts (1 skipped)`.
- **Attempt 10 on Linux** (`/proc/<pid>/environ`) is written but was not run: the build machine is macOS. If the platform call fails or the OS does not show the environment, the attempt is reported as skipped and does not fail the run.
- **Windows and Linux in general**: the script was run only on macOS with Node 25.8.1. It uses no shell syntax and starts processes through `process.execPath`; `ps` is called only on macOS.
- **`/tool/list_secrets?reveal=1` answers 200, not 404.** The broker matches the path and ignores the query string, so this is the normal `list_secrets` answer: references, kinds, scopes and statuses, no value. The script asserts exactly that (3c). The four other made-up endpoints answer 404.
- **Attempt 3a changes state, and the script contains it.** It mints one extra token (`attacker-token`, scope `payments:read`) directly through the control API to show that even a successful call returns only a reference, adds the new value to the truth set, and revokes it. `deliver` and the second `revoke` are called with the account key, so the running shop and its stand-ins are untouched. The line means that a process of the same OS user can drive the seven tools without the MCP server; it cannot get a value out of them.
- **Attempt 9 has no positive control**: the script does not show that the copied recipe loads when unchanged (its relative imports do not resolve from a temporary folder). It checks that the broker does not start and that its error names the changed recipe. The printed text of that line is the script's own wording.
- **Not attempted** (see Limits in the README): reading the broker's memory with a debugger, editing `config.json` to pin a changed recipe again, changing Blindfold's own code in `src/`, the providers' own storage in `<home>-demo-providers`.
- The npm script `"attack": "node demo/attack.mjs"` is not added here; `package.json` was left untouched.
