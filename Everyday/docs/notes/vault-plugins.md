# Vault plug-ins: notes

## What was added

- **A third vault form in the configuration.** `"vault": { "type": "module", "module": "/abs/adapter.mjs", "sha256": "...", "file": "...", "options": { ... } }`. `src/vault/index.mjs` checks the file's SHA-256 (with `fileHash` from `src/broker/recipes.mjs`), then loads it with a dynamic import through `pathToFileURL`. Refusals: `vault_module_missing` (no file, or a path that is not absolute), `vault_module_changed` (hash mismatch, or no hash at all: an unpinned module is never loaded), `vault_module_invalid` (the import fails, `create` or `open` is missing, or the returned object lacks `get`, `set`, `list`, `delete`). Adapters are called as `create(file, masterPassword, options)` and `open(file, masterPassword, options)`; the built-in ones ignore the third argument. `vaultTypes` is still `['file', 'kdbx']`.
- **`vaultSpec` in `src/home.mjs`** passes `module`, `sha256` and `options` through; `file` is optional for a module vault. The output for `file` and `kdbx` is unchanged.
- **The contract as code**, `src/vault/contract.mjs`: `checkVaultAdapter(adapter, { makeFile, options })` returns `[{ name, ok, detail, skipped? }]` for ten checks and never throws. An adapter that exports `storage = 'remote'` gets the two checks that inspect a local file reported as skipped. A detail never contains the test value.
- **The command**, `src/cli/check-vault.mjs`: `node src/cli/check-vault.mjs <adapter.mjs> [options as JSON]`. Exit code 0 when nothing failed, 1 when a check failed or the module does not load, 2 on wrong usage.
- **Tests.** `test/vault-contract.test.mjs` now runs the shared contract for `file` and `kdbx` through `createVault` and `openVault`. `test/vault-plugin.test.mjs` covers the loader, `vaultSpec`, the options reaching the adapter, a module changed after pinning, the checker on good, remote and clear-text fixtures, and the command's exit codes. Fixtures are in `test/fixtures/`.
- **The guide**, `docs/adding-a-vault.md`, and **the skill** for a contributor's Claude Code, `.claude/skills/add-vault/SKILL.md`.

Two deliberate differences from the brief, both on the safe side:

- `check-vault` prints the configuration JSON only when no check failed. For a failing adapter it prints the check lines and the SHA-256, then says that the adapter does not keep the contract.
- `check-vault` takes an optional second argument, a JSON object passed to the adapter as `options`. Without it a remote adapter that needs a server address could not be checked.

## Output of `check-vault` for the KDBX adapter

Run in `Everyday/` as `node src/cli/check-vault.mjs src/vault/kdbx-vault.mjs`, exit code 0. The only edit: the absolute path of the local checkout is shortened to `<repo>`.

```
Vault adapter: <repo>/Everyday/src/vault/kdbx-vault.mjs
  ok       round trip of an entry, including one with value null
  ok       list returns the references sorted
  ok       delete returns true, then false
  ok       a second handle on the same vault sees the first one's writes
  ok       the secret value is not in the stored bytes in clear text, base64 or hex
  ok       a weak master password is refused with weak_master_password
  ok       a wrong master password is refused with wrong_master_password
  ok       opening a missing vault gives no_vault
  ok       create refuses to replace an existing vault with vault_exists
  ok       a damaged file gives vault_corrupt and its bytes are unchanged
10 checks: 10 ok, 0 failed, 0 skipped
sha256: e64154783d1dcee8b9cb37bc2dc989f7780a69a9e7e0216847781245eca70510
Put this under "vault" in the Blindfold configuration (config.json in the Blindfold home):
{
  "type": "module",
  "module": "<repo>/Everyday/src/vault/kdbx-vault.mjs",
  "sha256": "e64154783d1dcee8b9cb37bc2dc989f7780a69a9e7e0216847781245eca70510",
  "file": "kdbx-vault.vault",
  "options": {}
}
```

## A paragraph for the README

> **Your own password manager.** A vault adapter is one module with four methods (`get`, `set`, `list`, `delete`). Besides the two built-in vaults, the configuration accepts a third-party adapter: `"vault": { "type": "module", "module": "/path/adapter.mjs", "sha256": "..." }`. The module is pinned by SHA-256, like a service recipe, because it runs inside the broker and sees every value. `npm run check-vault -- path/to/adapter.mjs` holds any adapter to the same contract as the built-in ones (ten checks, among them: no readable value in the stored bytes, and a vault that fails to open is never overwritten) and prints the hash and the configuration to paste. Adapters talk to the password manager in-process, through a library or an HTTP API; adapters that drive a command-line client are not accepted, because its unlocked session is usable by any process of the same user, the agent's shell included. The guide is [docs/adding-a-vault.md](docs/adding-a-vault.md); a contributor's Claude Code follows the skill in `.claude/skills/add-vault`.

## Not verified, and what is left

- **There is no owner command that creates a module vault.** `demo/setup.mjs` accepts only the built-in types (it validates `--vault` against `vaultTypes`), and it also stores the owner's identity in the vault it creates. The module form is proven programmatically (`createVault` and `openVault` through `vaultSpec`, in `test/vault-plugin.test.mjs`), not by a full demo run on a module vault. To close this, setup would accept an adapter path and its hash.
- **No adapter for a remote store was written.** The `storage = 'remote'` path is exercised by a fixture that reuses the file vault. How a remote adapter obtains its credential at `create` time (a hidden prompt in the owner's terminal) is described in the guide and not exercised.
- **The table of routes in the guide comes from general knowledge.** No vendor API was called and no vendor documentation was read during the event; the guide says so.
- **The pin covers one file.** What the adapter imports is not hashed, and the file is read once for the hash and once more by the import. The same holds for service recipes.
- **The test count changed.** `npm test` reports 33 here (Node 25). `node --test` also counts each of the four files in `test/fixtures/` as a passing test, because it runs every `.mjs` file under `test/`. The README and the spec say 27.
- **Platforms.** Everything was run on macOS with Node 25 only. The code uses `node:path` and `pathToFileURL` and no shell, but Windows, Linux and Node 20 were not run here; the GitHub Actions workflow will show them.
- **The skill** was written, not run by a separate Claude Code session.
