---
name: add-vault
description: Use when someone asks to add support for a password manager or a secrets store to Blindfold ("support 1Password", "connect my Bitwarden", "use HashiCorp Vault as the vault", "write a vault adapter"). Walks through writing, checking and registering a vault adapter without exposing a secret.
---

# Add a vault adapter to Blindfold

A vault adapter connects one password manager or secrets store to Blindfold. It runs inside the broker and sees every value, so it is held to a contract and to a few security rules. Follow the steps in order.

1. **Read first.** `docs/adding-a-vault.md` in full, then the two built-in adapters, `src/vault/file-vault.mjs` and `src/vault/kdbx-vault.mjs`, and the contract in `src/vault/contract.mjs`.

2. **Ask the human two questions** and wait for the answers: which password manager or secrets store, and how a program authenticates to it (a file with a master password, a service-account or machine-account token, something else). Do not guess either.

3. **Choose the route, and refuse the command-line one.** The adapter talks to the store in-process: through a library or an HTTP API. If the only route is a command-line client (`op`, `bw`, the macOS `security` command, `secret-tool`) or an OS keychain, do not write the adapter. Explain why: the unlocked session of such a client can be used by any process of the same OS user, including your own shell, so the agent could run the same command and read the value, and Blindfold would protect nothing. Offer the routes from the table in `docs/adding-a-vault.md` instead. Do not weaken this because the human finds it inconvenient; if they insist, stop and say it is a decision for the project owner.

4. **Read the vendor's current documentation** for the API or SDK before writing a call. Do not write endpoint paths, package names, field names or version numbers from memory. If you cannot reach the documentation, say so and ask the human for it.

5. **Write the adapter in its own file**, one ES module, plain JavaScript for Node 20 or newer, nothing platform-specific, no native modules. Export `create(file, masterPassword, options)` and `open(file, masterPassword, options)`; each returns an object with async `get`, `set`, `list`, `delete`. If the secrets are not in a local file, also export `storage = 'remote'`. Keep to the rules in the guide:
   - the master password is the only input from the human; for a remote store it unlocks the adapter's own credential, kept in a small local encrypted file;
   - no credential from an environment variable, from `options`, or from a file the agent can read;
   - never log, print or return a value, and never put one into an error message;
   - never overwrite what could not be opened; `create` never replaces an existing vault;
   - atomic writes (`writeFileAtomic` in `src/home.mjs`);
   - the error codes `weak_master_password`, `wrong_master_password`, `no_vault`, `vault_exists`, `vault_corrupt`.

6. **Run the checker until every check passes**: `npm run check-vault -- path/to/adapter.mjs` (a JSON object with options may follow the path). Fix the adapter, not the contract. Do not edit `src/vault/contract.mjs` to make a check pass. For a remote store, run the checks against a local fake of its API that you write for the tests, not against a real account.

7. **Add tests** in `test/`: the contract through `checkVaultAdapter`, and the fake API for a remote store. `npm test` must pass.

8. **Never put a real credential** into the repository, a test, a fixture, a command line or the chat, and never ask the human to paste one to you. If a real account must be tried, the human does it in their own terminal, and you see only whether it worked.

9. **Hand over.** Show the human the full `check-vault` output, the SHA-256 and the configuration JSON it printed. Add the row and the options to `docs/adding-a-vault.md`. Say plainly what was not tested against a real account. The human, not you, puts the JSON under `"vault"` in the Blindfold configuration: do not read or edit the Blindfold home (`~/.blindfold`).
