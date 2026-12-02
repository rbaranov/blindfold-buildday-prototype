// Service recipes are plug-ins: each is a module that says how to register
// with one provider, which secret kinds exist, the widest scopes allowed and
// how to revoke. The owner's configuration lists them:
//
//   "recipes": { "acmepay": { "module": "/abs/path/acmepay.mjs", "sha256": "..." } }
//
// A recipe runs inside the broker and sees real values, so its file is pinned:
// the broker refuses to load a recipe whose content differs from what the
// owner approved at setup.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BlindfoldError } from '../errors.mjs';

export function fileHash(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export async function loadRecipes(config) {
  const recipes = {};
  for (const [service, spec] of Object.entries(config.recipes || {})) {
    if (!spec?.module || !fs.existsSync(spec.module)) {
      throw new BlindfoldError('recipe_missing', `The recipe for "${service}" is not at ${spec?.module}.`,
        'Fix "recipes" in the Blindfold configuration.');
    }
    if (fileHash(spec.module) !== spec.sha256) {
      throw new BlindfoldError('recipe_changed', `The recipe file for "${service}" changed since the owner approved it: ${spec.module}.`,
        'Review the file. If the change is yours, update its sha256 in the Blindfold configuration.');
    }
    const recipe = (await import(pathToFileURL(spec.module).href)).default;
    if (!recipe || recipe.service !== service || typeof recipe.provision !== 'function' || !recipe.kinds) {
      throw new BlindfoldError('recipe_invalid', `The recipe module for "${service}" does not export a recipe for that service.`);
    }
    recipes[service] = recipe;
  }
  return recipes;
}
