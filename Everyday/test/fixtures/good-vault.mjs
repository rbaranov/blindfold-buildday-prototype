// Test fixture: a third-party adapter that keeps the contract. It reuses the
// built-in encrypted file and records the options it was called with.
import * as fileVault from '../../src/vault/file-vault.mjs';

export const seenOptions = [];

export async function create(file, masterPassword, options) {
  seenOptions.push(options);
  return fileVault.create(file, masterPassword);
}

export async function open(file, masterPassword, options) {
  seenOptions.push(options);
  return fileVault.open(file, masterPassword);
}
