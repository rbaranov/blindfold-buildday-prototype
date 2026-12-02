// Test fixture: an adapter that declares its secrets are not in a local file.
// The contract must report the file-based checks as skipped, not failed.
export { create, open } from '../../src/vault/file-vault.mjs';

export const storage = 'remote';
