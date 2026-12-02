#!/usr/bin/env node
// Owner-side command for steps only a person can do. A recipe declares them,
// `preflight` shows the agent which are still open, and the owner marks one as
// done here after finishing it at the provider:
//
//   npm run owner-step -- list
//   npm run owner-step -- done <service> <id>
//
// It stores no secret, so it needs no master password. Exit code 1 when the
// service or the step is unknown, 2 for wrong usage.
import { loadRecipes } from '../broker/recipes.mjs';
import { BlindfoldError } from '../errors.mjs';
import { homeDir, loadConfig } from '../home.mjs';
import { checkNode } from '../owner.mjs';
import { isStepDone, markOwnerStep, readOwnerSteps } from '../owner-steps.mjs';

checkNode();
const USAGE = 'Usage: npm run owner-step -- list\n       npm run owner-step -- done <service> <id>';
const [command, service, id, ...rest] = process.argv.slice(2);

try {
  const home = homeDir();
  const recipes = await loadRecipes(loadConfig(home));
  const declared = Object.entries(recipes).flatMap(([name, recipe]) => (recipe.humanSteps || []).map((step) => ({ service: name, step })));

  if (command === 'list' && service === undefined) {
    const record = readOwnerSteps(home);
    if (declared.length === 0) console.log('No configured recipe declares a step for the owner.');
    for (const { service: name, step } of declared) {
      const done = isStepDone(record, name, step.id);
      console.log(`${done ? `done ${record[name][step.id]}` : 'PENDING'}  ${name} ${step.id}: ${step.title}`);
      if (!done) console.log(`    needed for: ${(step.requiredForScopes || []).map((s) => `scope ${s}`).join(', ') || 'see the recipe'}\n    how: ${step.how}`);
    }
  } else if (command === 'done' && service !== undefined && id !== undefined && rest.length === 0) {
    if (!Object.hasOwn(recipes, service)) {
      console.error(`Blindfold has no recipe for service "${service}". Configured: ${Object.keys(recipes).join(', ') || 'none'}.`);
      process.exit(1);
    }
    const found = declared.find((d) => d.service === service && d.step.id === id);
    if (!found) {
      const ids = declared.filter((d) => d.service === service).map((d) => d.step.id);
      console.error(`The recipe for "${service}" declares no step "${id}". Declared: ${ids.join(', ') || 'none'}.`);
      process.exit(1);
    }
    const at = markOwnerStep(home, service, id);
    console.log(`Marked as done at ${at}: ${service} ${id} (${found.step.title}).`);
  } else {
    console.error(USAGE);
    process.exit(2);
  }
} catch (err) {
  console.error(err instanceof BlindfoldError ? `${err.message}${err.hint ? `\n${err.hint}` : ''}` : err.message);
  process.exit(1);
}
