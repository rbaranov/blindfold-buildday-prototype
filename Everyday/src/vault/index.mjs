// Vault adapters, chosen by configuration. An adapter is a module with two
// functions, create(file, masterPassword, options) and
// open(file, masterPassword, options), each returning an object with four
// async methods: get(ref), set(ref, entry), list(), delete(ref).
//
// Built in:      "vault": { "type": "file" | "kdbx", "file": "<name in the Blindfold home>" }
// Third party:   "vault": { "type": "module", "module": "/abs/path/adapter.mjs",
//                           "sha256": "<hash of that file>", "file": "<optional>", "options": { ... } }
//
// An adapter runs inside the broker and sees every value, so a third-party
// module is pinned like a service recipe: the broker refuses to load a file
// whose content differs from what the owner approved. The contract an adapter
// must keep is in contract.mjs; `npm run check-vault -- <module>` runs it.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileHash } from '../broker/recipes.mjs';
import { BlindfoldError } from '../errors.mjs';

const adapters = {
  file: () => import('./file-vault.mjs'),
  kdbx: () => import('./kdbx-vault.mjs'),
};

/** The built-in adapters. A third-party adapter is configured with type "module". */
export const vaultTypes = Object.keys(adapters);

const METHODS = ['get', 'set', 'list', 'delete'];
const CONFIG_HINT = 'Fix "vault" in the Blindfold configuration.';

async function loadModuleAdapter(spec) {
  const file = spec.module;
  if (typeof file !== 'string' || !path.isAbsolute(file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new BlindfoldError('vault_module_missing', `The vault adapter module is not at ${file}.`,
      `${CONFIG_HINT} "module" must be the absolute path of the adapter file.`);
  }
  // No pin is treated like a wrong pin: an unpinned module is never loaded.
  if (typeof spec.sha256 !== 'string' || fileHash(file) !== spec.sha256.toLowerCase()) {
    throw new BlindfoldError('vault_module_changed',
      `The vault adapter file does not match the sha256 the owner approved: ${file}.`,
      'Review the file. If the change is yours, run `npm run check-vault -- <module>` and put the sha256 it prints into the Blindfold configuration.');
  }
  let mod;
  try {
    mod = await import(pathToFileURL(file).href);
  } catch (err) {
    throw new BlindfoldError('vault_module_invalid', `The vault adapter module ${file} could not be loaded: ${err?.message}`,
      'Run `npm run check-vault -- <module>` to see what is wrong.');
  }
  if (typeof mod.create !== 'function' || typeof mod.open !== 'function') {
    throw new BlindfoldError('vault_module_invalid', `The vault adapter module ${file} does not export the functions create and open.`,
      'See docs/adding-a-vault.md for the adapter interface.');
  }
  return mod;
}

async function adapter(spec) {
  if (spec?.type === 'module') return loadModuleAdapter(spec);
  if (!spec || !Object.hasOwn(adapters, spec.type)) {
    throw new BlindfoldError('unknown_vault_type', `There is no vault adapter "${spec?.type}".`,
      `Available: ${vaultTypes.join(', ')}, or "module" for an adapter of your own (docs/adding-a-vault.md).`);
  }
  return adapters[spec.type]();
}

function checked(vault, spec) {
  if (!vault || METHODS.some((name) => typeof vault[name] !== 'function')) {
    throw new BlindfoldError('vault_module_invalid',
      `The vault adapter "${spec.module ?? spec.type}" did not return an object with the methods ${METHODS.join(', ')}.`,
      'See docs/adding-a-vault.md for the adapter interface.');
  }
  return vault;
}

export async function createVault(spec, masterPassword) {
  return checked(await (await adapter(spec)).create(spec.file, masterPassword, spec.options ?? {}), spec);
}

export async function openVault(spec, masterPassword) {
  return checked(await (await adapter(spec)).open(spec.file, masterPassword, spec.options ?? {}), spec);
}
