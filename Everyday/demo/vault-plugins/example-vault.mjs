// An example of a third-party vault adapter, loaded by Blindfold as a plug-in:
//
//   "vault": { "type": "module", "module": "/abs/path/example-vault.mjs", "sha256": "..." }
//
// An adapter exports create(file, masterPassword, options) and
// open(file, masterPassword, options); each returns an object with four async
// methods: get(ref), set(ref, entry), list(), delete(ref). This one keeps the
// secrets in Blindfold's own encrypted file format, so it shows the plug-in
// path without bringing in another password manager. A real adapter would talk
// to its password manager here, in-process, through a library or an HTTP API.
// See docs/adding-a-vault.md.
import * as fileVault from '../../src/vault/file-vault.mjs';

export async function create(file, masterPassword) {
  return fileVault.create(file, masterPassword);
}

export async function open(file, masterPassword) {
  return fileVault.open(file, masterPassword);
}
