// Vault adapters, chosen by configuration ("vault": {"type": ..., "file": ...}).
// An adapter is a module with two functions, create(file, masterPassword) and
// open(file, masterPassword), each returning an object with four async
// methods: get(ref), set(ref, entry), list(), delete(ref).
// Adding a password manager means adding a module here; the broker does not change.
import { BlindfoldError } from '../errors.mjs';

const adapters = {
  file: () => import('./file-vault.mjs'),
  kdbx: () => import('./kdbx-vault.mjs'),
};

export const vaultTypes = Object.keys(adapters);

async function adapter(type) {
  if (!adapters[type]) {
    throw new BlindfoldError('unknown_vault_type', `There is no vault adapter "${type}".`, `Available: ${vaultTypes.join(', ')}.`);
  }
  return adapters[type]();
}

export async function createVault(spec, masterPassword) {
  return (await adapter(spec.type)).create(spec.file, masterPassword);
}

export async function openVault(spec, masterPassword) {
  return (await adapter(spec.type)).open(spec.file, masterPassword);
}
