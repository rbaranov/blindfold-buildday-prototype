# Adding a vault: connect your own password manager

Blindfold keeps secrets in a vault and never shows a value to the agent. Two vault adapters are built in: Blindfold's own encrypted file and KeePass (KDBX). Any other password manager or secrets store can be connected with an adapter of your own, added by configuration, without changing Blindfold's code, provided the manager has a programmatic interface (a library or an HTTP API).

If you work with Claude Code, ask it: "add support for <your password manager> to Blindfold". The skill in `.claude/skills/add-vault` walks it through this page.


To try the plug-in path before writing anything: `BLINDFOLD_VAULT_MODULE=demo/vault-plugins/example-vault.mjs npm run demo` runs the whole demo on the example adapter in `demo/vault-plugins/`, and `npm run setup -- --vault-module path/to/adapter.mjs` creates a real vault on yours.
## What an adapter is

One ES module that exports two functions. Each returns an object with four async methods.

```js
// my-vault.mjs
export const storage = 'remote';   // only if the secrets are NOT in a local file; otherwise leave it out

export async function create(file, masterPassword, options) { /* make a new, empty vault */ return handle; }
export async function open(file, masterPassword, options)   { /* unlock an existing one  */ return handle; }

// handle:
//   async get(ref)         -> the entry, or null when there is none
//   async set(ref, entry)  -> stores or replaces the entry
//   async list()           -> every reference, sorted
//   async delete(ref)      -> true if the entry existed, false if not
```

- `ref` is a string such as `vault://acmepay/api-token`.
- `entry` is a plain JSON object: `{ ref, service, kind, value, scopes, revokedAt, ... }`. `value` is the secret, a string, or `null` after revocation. Every field must come back from `get` exactly as it was stored, and `null` must stay `null`, not turn into an empty string. The simplest way to keep that is to store the fields other than `value` as one JSON string next to it.
- `file` is the path from the configuration (`"file"`, a name in the Blindfold home or an absolute path). `options` is the `"options"` object from the configuration, for things that are not secret: a server address, a vault or project name.
- Two handles on the same vault must see each other's writes, so read the store on every call instead of caching it.
- Errors carry a `code` property (inside this repository: `BlindfoldError` from `src/errors.mjs`): `weak_master_password` (shorter than 8 characters), `wrong_master_password`, `no_vault` (opening what was never created), `vault_exists` (`create` never replaces anything), `vault_corrupt`.

`src/vault/file-vault.mjs` (about 130 lines) and `src/vault/kdbx-vault.mjs` are complete examples.

## The master password when the secrets are remote

The master password is the one thing the owner types into the broker; nothing else reaches your adapter from a human. With a local vault it decrypts the file. With a remote store (1Password, HashiCorp Vault, a cloud secret store) the adapter needs a credential of its own, for example a service-account token, and the master password is what unlocks it: the adapter keeps that credential in a small local file (the `file` argument), encrypted under a key derived from the master password, the same way `file-vault.mjs` encrypts its content.

- `create` runs once, in the owner's own terminal, during setup. That is the moment to obtain the credential, with a hidden prompt, and write the encrypted file.
- `open` decrypts it. A master password that does not decrypt it is `wrong_master_password`; a missing file is `no_vault`.
- The adapter must not read its credential from an environment variable, from `options`, or from any file the agent can read. The configuration is a plain file, and environments are visible to other processes of the same user. A credential the agent can read is a secret the agent can fetch by itself.

## Security rules

1. **In-process only: a library or an HTTP API.** The adapter runs inside the broker and talks to the password manager directly. An adapter that starts a command-line client (`op`, `bw`, the macOS `security` command, `secret-tool`) is not accepted by default. The unlocked session of such a client belongs to the OS user, not to the broker: any process of the same user can use it, and the agent's shell is one of them. The agent could run the same command and read the value, and Blindfold would protect nothing. Security comes before convenience here.
2. **Never log, print or return a value**, and never put one into an error message. Do not pass the store's error bodies through: they may echo a credential.
3. **Never overwrite what you could not open.** A file that fails to parse or decrypt is reported as `vault_corrupt` and left byte for byte as it was. `create` refuses when anything already exists at the path.
4. **Atomic writes.** Write to a temporary file in the same folder and rename it over the old one (`writeFileAtomic` in `src/home.mjs`), so that a crash never leaves half a vault.
5. **No secrets on disk in the clear**, in base64 or in hex. The checker reads the bytes you stored.
6. **Keep the adapter in one file and depend on as little as possible.** The pin below covers that one file, not what it imports. Prefer the store's HTTP API through Node's built-in `fetch`.

## Check the adapter

```bash
npm run check-vault -- path/to/my-vault.mjs
npm run check-vault -- path/to/my-vault.mjs '{"url":"http://127.0.0.1:8200"}'
```

The second form passes a JSON object to the adapter as `options`. The command runs the contract from `src/vault/contract.mjs` in a temporary folder with made-up values: round trip (including `value: null`), sorted `list`, `delete`, a second handle, no readable value in the stored bytes, and the five refusals above, including a damaged file that must stay unchanged. It prints one line per check and exits with 0 only when nothing failed. An adapter that exports `storage = 'remote'` gets the two checks that inspect a local file reported as `skipped`; it needs something to talk to during the check, a local fake of the store's API or a throwaway test account, never a real one with real secrets.

## Register it

When every check passes, the command prints the file's SHA-256 and the JSON for the configuration. Put it under `"vault"` in `config.json` in the Blindfold home (`~/.blindfold`, or `BLINDFOLD_HOME`):

```json
"vault": {
  "type": "module",
  "module": "/absolute/path/to/my-vault.mjs",
  "sha256": "<printed by check-vault>",
  "file": "my-vault.vault",
  "options": {}
}
```

The hash is a pin. An adapter sees every value, so the broker refuses a module whose content differs from what the owner approved (`vault_module_changed`), a module that is not there (`vault_module_missing`) and one without `create` and `open` (`vault_module_invalid`). After any edit, read the change, run `check-vault` again and update the hash. Keep the adapter file outside the agent's workspace.

`npm run setup` creates vaults of the built-in types only. A module vault is created by calling `createVault` from `src/vault/index.mjs` with the spec above, as `test/vault-plugin.test.mjs` does.

## Which route for which password manager

**These routes come from general knowledge and were not tested during the event. Check the vendor's current documentation before writing an adapter.**

| Password manager | Route | Accepted |
|---|---|---|
| KeePass (KDBX) | Built in: `"vault": { "type": "kdbx", "file": "vault.kdbx" }` | Yes, tested |
| 1Password | Its official SDK with a service-account token, or 1Password Connect over HTTP | Yes |
| Bitwarden | Secrets Manager with a machine account, over its API or SDK. The personal vault has no API meant for this | Yes, Secrets Manager only |
| HashiCorp Vault | The KV version 2 secrets engine over HTTP | Yes |
| Cloud secret stores, such as AWS Secrets Manager | Their HTTP APIs or SDKs | Yes |
| OS keychains: macOS Keychain, Windows Credential Manager, GNOME Keyring | Reachable only through platform tools that any process of the same user can call | Not by default |

An OS keychain would become acceptable if the item were bound to a signed helper application, so that only that helper could read it. That is platform-specific work, and Blindfold has none of it today.

## What a pull request for a new adapter must contain

1. The adapter, in its own file under `src/vault/`, with no native modules.
2. The full output of `npm run check-vault` for it, every check `ok` (or `skipped` for a remote store, with a sentence on what it was checked against).
3. Tests in `test/`: at least the contract through `checkVaultAdapter`. For a remote store, a local fake of its API in the test, never a real account.
4. A note in the docs: a row in the table above, the options the adapter reads, and what was not tested against a real account.
5. No real credential anywhere: not in the code, the tests, the fixtures or the pull request text.
