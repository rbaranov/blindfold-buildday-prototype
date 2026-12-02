// The broker is the only place where a secret value exists in memory.
// It takes a value from a service recipe, hands it to the vault and to a
// delivery target, and returns a reference. No method returns a value.
import { BlindfoldError } from '../errors.mjs';
import { redact } from '../leakscan.mjs';
import { isStepDone } from '../owner-steps.mjs';
import * as processTarget from './targets/process.mjs';

const REF = /^vault:\/\/([a-z0-9-]+)\/([a-z0-9-]+)$/;

export const refOf = (service, name) => `vault://${service}/${name}`;

function requireString(value, what) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new BlindfoldError('bad_input', `"${what}" is required and must be a non-empty string.`);
  }
  return value.trim();
}

export class Broker {
  constructor({ config, vault, audit, recipes, logsDir, gateway = null, runDir = null, ownerSteps = () => ({}) }) {
    this.ownerSteps = ownerSteps;
    this.gateway = gateway;
    this.runDir = runDir;
    this.config = config;
    this.vault = vault;
    this.audit = audit;
    this.recipes = recipes;
    this.logsDir = logsDir;
  }

  #recipe(service) {
    const name = requireString(service, 'service');
    const recipe = this.recipes[name];
    if (!recipe || !this.config.services?.[name]) {
      throw new BlindfoldError('unknown_service', `Blindfold has no recipe for service "${name}".`,
        `Known services: ${Object.keys(this.recipes).filter((s) => this.config.services?.[s]).join(', ') || 'none'}.`);
    }
    return recipe;
  }

  #target(target) {
    const name = requireString(target, 'target');
    const def = this.config.targets?.[name];
    if (!def) {
      throw new BlindfoldError('unknown_target', `The owner has not declared a delivery target "${name}".`,
        `Declared targets: ${Object.keys(this.config.targets || {}).join(', ') || 'none'}.`);
    }
    return { name, def };
  }

  /** "proxy" (default): the application gets stand-ins. "direct": it gets the real values. */
  #mode(t) {
    const mode = t.def.mode || 'proxy';
    if (mode === 'proxy' && !this.gateway) {
      throw new BlindfoldError('no_gateway', `Target "${t.name}" is in proxy mode, but this broker has no gateway.`);
    }
    return mode;
  }

  async #entry(ref) {
    if (typeof ref !== 'string' || !REF.test(ref)) {
      throw new BlindfoldError('bad_reference', `"${ref}" is not a vault reference.`, 'References look like vault://service/name.');
    }
    const entry = await this.vault.get(ref);
    if (!entry) {
      throw new BlindfoldError('unknown_reference', `Nothing is stored under ${ref}.`, 'Call list_secrets to see what exists.');
    }
    return entry;
  }

  async #ctx(service) {
    const account = await this.vault.get(refOf(service, 'account'));
    if (!account || account.revokedAt) {
      throw new BlindfoldError('not_registered', `There is no ${service} account in the vault yet.`,
        `Call register with service "${service}" first.`);
    }
    return { ...this.config.services[service], accountKey: account.value, accountId: account.providerId };
  }

  async #secrets() {
    const out = [];
    for (const ref of await this.vault.list()) {
      const entry = await this.vault.get(ref);
      if (entry?.value) out.push({ ref, value: entry.value });
    }
    return out;
  }

  /** Human-only steps of a recipe that the owner has not marked as done. */
  async #pendingSteps(recipe) {
    const record = await this.ownerSteps();
    return (recipe.humanSteps || []).filter((step) => !isStepDone(record, recipe.service, step.id));
  }

  /**
   * Scopes that wait for a human step are refused before the provider is
   * called. When the agent named no scopes, the default leaves them out.
   */
  async #gateScopes(recipe, asked, explicit) {
    const pending = await this.#pendingSteps(recipe);
    const stepFor = (scope) => pending.find((step) => (step.requiredForScopes || []).includes(scope));
    const free = asked.filter((scope) => !stepFor(scope));
    if (free.length === asked.length || (!explicit && free.length)) return free;
    const steps = [...new Set(asked.map(stepFor).filter(Boolean))];
    const gated = asked.filter((scope) => stepFor(scope));
    throw new BlindfoldError('needs_owner',
      `Scope ${gated.join(', ')} at "${recipe.service}" waits for a step only the owner can do: ${steps.map((step) => `${step.title} (${step.id})`).join('; ')}. The command in the hint is for the owner: do not run it yourself.`,
      steps.map((step) => step.how).filter(Boolean).join(' ') || 'Ask the owner to complete the step and mark it as done with `npm run owner-step`.');
  }

  #done(tool, args, result) {
    this.audit?.record(tool, args, {
      ok: true, ...(result.ref ? { ref: result.ref } : {}), ...(result.status ? { status: result.status } : {}), ...(result.terms ? { terms: result.terms } : {}),
    });
    return result;
  }

  describeService({ service }) {
    const recipe = this.#recipe(service);
    return {
      service: recipe.service,
      title: recipe.title,
      registration: recipe.registration,
      agent_may_register: (this.config.policy?.register || []).includes(recipe.service),
      kinds: Object.fromEntries(Object.entries(recipe.kinds).map(([kind, k]) => [kind, {
        description: k.description,
        ...(k.maxScopes ? { scopes_allowed: k.maxScopes } : {}),
        ...(k.events ? { events: k.events } : {}),
        ...(k.needs ? { needs: k.needs } : {}),
      }])),
      targets: Object.fromEntries(Object.entries(this.config.targets || {}).map(([name, t]) => [name, { accepts_env: t.acceptsEnv }])),
    };
  }

  /**
   * What a task will need from the owner, asked once at the start. For each
   * service: what Blindfold does by itself now, and what only the owner can do.
   * Never throws for an unknown service, so one call covers the whole task.
   */
  async preflight({ services } = {}) {
    const configured = Object.keys(this.recipes).filter((s) => Object.hasOwn(this.config.services || {}, s));
    if (services !== undefined && (!Array.isArray(services) || services.length === 0 || services.length > 50
      || services.some((s) => typeof s !== 'string' || !s.trim() || s.length > 100))) {
      throw new BlindfoldError('bad_input', '"services" must be a non-empty list of service names.',
        `Omit "services" to check every configured service: ${configured.join(', ') || 'none'}.`);
    }
    const names = services === undefined ? configured : [...new Set(services.map((s) => s.trim()))];
    const record = await this.ownerSteps();
    const identity = this.config.identity?.ref ? await this.vault.get(this.config.identity.ref) : null;
    const webhookTargetsFor = (service) => Object.entries(this.config.targets || {})
      .filter(([, t]) => t.webhookPaths?.[service] ?? t.webhookPath).map(([name]) => name);
    const out = [];
    for (const name of names) {
      if (!Object.hasOwn(this.recipes, name) || !Object.hasOwn(this.config.services || {}, name)) {
        out.push({
          service: name, unknown: true, can_do_now: [],
          needs_owner: [{
            id: 'no-recipe',
            title: `Add a Blindfold recipe for "${name}"`,
            why: 'Blindfold has no recipe for this service, so it can neither register there nor create a secret',
            how: `Add a recipe module for "${name}" under "recipes" and "services" in the Blindfold configuration and restart the broker. Configured services: ${configured.join(', ') || 'none'}.`,
            blocks: `everything at ${name}`,
          }],
        });
        continue;
      }
      const recipe = this.recipes[name];
      const canDoNow = [];
      const needsOwner = [];
      const account = await this.vault.get(refOf(name, 'account'));
      if (account && !account.revokedAt) {
        canDoNow.push('already registered');
      } else {
        const blocks = `everything at ${name}: registration and every secret kind`;
        if (!(this.config.policy?.register || []).includes(name)) {
          needsOwner.push({
            id: 'allow-registration',
            title: `Allow the agent to register with "${name}"`,
            why: 'There is no account yet, and the owner decides which services the agent may sign up with; this one is not on the list',
            how: `Add "${name}" to policy.register in the Blindfold configuration and restart the broker.`,
            blocks,
          });
        }
        if (!recipe.register) {
          needsOwner.push({
            id: 'create-account',
            title: `Create the "${name}" account`,
            why: 'There is no account yet, and the recipe for this service cannot register one by itself',
            how: 'Create the account once with `npm run setup`.',
            blocks,
          });
        } else if (!identity?.value) {
          needsOwner.push({
            id: 'connect-identity',
            title: 'Connect an owner identity',
            why: 'There is no account yet, and Blindfold signs up through the owner\'s identity provider; no identity is connected',
            how: 'Connect an identity once with `npm run setup`.',
            blocks,
          });
        }
        if (needsOwner.length === 0) canDoNow.push('register (through the identity provider)');
      }
      const reachable = needsOwner.length === 0;
      const pending = (recipe.humanSteps || []).filter((step) => !isStepDone(record, name, step.id));
      const gated = (scope) => pending.some((step) => (step.requiredForScopes || []).includes(scope));
      const webhookTargets = webhookTargetsFor(name);
      for (const [kind, spec] of Object.entries(recipe.kinds)) {
        if (spec.needs === 'target' && webhookTargets.length === 0) {
          needsOwner.push({
            id: `declare-target-for-${kind}`,
            title: `Declare a delivery target that can receive "${kind}" events`,
            why: 'This secret kind is created for a delivery target with a webhook path, and the owner has declared none',
            how: 'Add a target with "webhookPath" under "targets" in the Blindfold configuration and restart the broker.',
            blocks: `${kind} at ${name}`,
          });
        } else if (reachable && spec.maxScopes) {
          const free = spec.maxScopes.filter((scope) => !gated(scope));
          if (free.length) canDoNow.push(`provision ${kind} with scopes ${free.join(', ')}`);
        } else if (reachable) {
          canDoNow.push(spec.needs === 'target' ? `provision ${kind} for target ${webhookTargets.join(' or ')}` : `provision ${kind}`);
        }
      }
      for (const step of pending) {
        const blocked = Object.entries(recipe.kinds).flatMap(([kind, spec]) => {
          const scopes = (spec.maxScopes || []).filter((scope) => (step.requiredForScopes || []).includes(scope));
          return scopes.length ? [`${kind} with scope ${scopes.join(', ')}`] : [];
        });
        needsOwner.push({
          id: String(step.id), title: String(step.title || step.id), why: String(step.why || ''), how: String(step.how || ''),
          blocks: blocked.join('; ') || 'nothing the recipe lists',
        });
      }
      out.push({ service: name, title: recipe.title, can_do_now: canDoNow, needs_owner: needsOwner });
    }
    const count = out.reduce((n, s) => n + s.needs_owner.length, 0);
    return this.#done('preflight', { services: names }, {
      summary: count ? `ask the owner once, now (${count} ${count === 1 ? 'item' : 'items'})` : 'ready',
      needs_owner_count: count,
      services: out,
    });
  }

  async register({ service }) {
    const recipe = this.#recipe(service);
    const ref = refOf(recipe.service, 'account');
    const existing = await this.vault.get(ref);
    if (existing && !existing.revokedAt) {
      return this.#done('register', { service }, { ref, status: 'already_registered', via: existing.via });
    }
    if (!(this.config.policy?.register || []).includes(recipe.service)) {
      throw new BlindfoldError('not_allowed', `The owner's policy does not allow the agent to register with "${recipe.service}".`,
        'Ask the owner to add the service to policy.register in the Blindfold configuration.');
    }
    if (!recipe.register) {
      throw new BlindfoldError('registration_unavailable', `The recipe for "${recipe.service}" cannot register an account by itself.`,
        'The owner creates the account once with `npm run setup`.');
    }
    const identity = this.config.identity?.ref ? await this.vault.get(this.config.identity.ref) : null;
    if (!identity?.value) {
      throw new BlindfoldError('no_identity', 'No owner identity is connected, so Blindfold cannot sign up on the owner\'s behalf.',
        'The owner connects an identity once with `npm run setup`.');
    }
    const result = await recipe.register({ ...this.config.services[recipe.service], identity: identity.value });
    await this.vault.set(ref, {
      ref, service: recipe.service, kind: 'account', value: result.value, providerId: result.providerId,
      via: result.via, termsAccepted: result.termsAccepted, createdAt: new Date().toISOString(), revokedAt: null,
    });
    return this.#done('register', { service }, {
      ref, status: 'registered', via: result.via, account: result.account,
      ...(result.termsAccepted ? { terms: `version ${result.termsAccepted} accepted under the owner's policy` } : {}),
    });
  }

  async provision({ service, kind, scopes, target, name }) {
    const recipe = this.#recipe(service);
    const kindName = requireString(kind, 'kind');
    const spec = recipe.kinds[kindName];
    if (!spec) {
      throw new BlindfoldError('unknown_kind', `Service "${recipe.service}" has no secret kind "${kindName}".`,
        `Available kinds: ${Object.keys(recipe.kinds).join(', ')}.`);
    }
    const entryName = name === undefined ? spec.defaultName : requireString(name, 'name');
    if (!/^[a-z0-9-]+$/.test(entryName) || entryName === 'account') {
      throw new BlindfoldError('bad_input', '"name" may contain only lowercase letters, digits and hyphens, and cannot be "account".');
    }
    const ref = refOf(recipe.service, entryName);
    const existing = await this.vault.get(ref);
    if (existing && !existing.revokedAt) {
      throw new BlindfoldError('already_exists', `${ref} already exists and is active.`,
        'Use it as it is, revoke it first, or pass another "name".');
    }
    const params = {};
    if (spec.maxScopes) {
      const asked = scopes === undefined ? spec.maxScopes : scopes;
      if (!Array.isArray(asked) || asked.length === 0 || asked.some((s) => typeof s !== 'string')) {
        throw new BlindfoldError('bad_input', '"scopes" must be a non-empty list of strings.');
      }
      const tooWide = asked.filter((s) => !spec.maxScopes.includes(s));
      if (tooWide.length) {
        throw new BlindfoldError('scope_not_allowed', `Scopes not allowed by the recipe: ${tooWide.join(', ')}.`,
          `Allowed scopes: ${spec.maxScopes.join(', ')}.`);
      }
      params.scopes = asked;
      // A scope behind a human-only step stops here, with the owner's instructions as the hint.
      params.scopes = await this.#gateScopes(recipe, asked, scopes !== undefined);
    }
    if (spec.needs === 'target') {
      const t = this.#target(target);
      if (!(t.def.webhookPaths?.[recipe.service] ?? t.def.webhookPath)) {
        throw new BlindfoldError('bad_target', `Target "${t.name}" does not declare a webhook path.`);
      }
      // In proxy mode the provider talks to the gateway, which verifies and re-signs.
      params.url = this.#mode(t) === 'proxy'
        ? this.gateway.inUrl(t.name, recipe.service)
        : `http://127.0.0.1:${t.def.port}${t.def.webhookPaths?.[recipe.service] ?? t.def.webhookPath}`;
      params.target = t.name;
    }
    const ctx = await this.#ctx(recipe.service);
    const made = await recipe.provision(kindName, params, ctx);
    await this.vault.set(ref, {
      ref, service: recipe.service, kind: kindName, value: made.value, providerId: made.providerId,
      scopes: made.scopes, url: made.url, target: params.target, createdAt: new Date().toISOString(), revokedAt: null,
    });
    return this.#done('provision', { service, kind: kindName, scopes: params.scopes, target, name: entryName }, {
      ref, kind: kindName, ...(made.scopes ? { scopes: made.scopes } : {}), ...(made.url ? { delivers_events_to: made.url } : {}),
    });
  }

  async listSecrets() {
    const out = [];
    for (const ref of await this.vault.list()) {
      const e = await this.vault.get(ref);
      out.push({
        ref, service: e.service, kind: e.kind, status: e.revokedAt ? 'revoked' : 'active',
        ...(e.scopes ? { scopes: e.scopes } : {}), created: e.createdAt,
      });
    }
    return { secrets: out };
  }

  async deliver({ target, env }) {
    const t = this.#target(target);
    if (!env || typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length === 0) {
      throw new BlindfoldError('bad_input', '"env" must map variable names to vault references.',
        `Target "${t.name}" accepts: ${(t.def.acceptsEnv || []).join(', ')}.`);
    }
    const mode = this.#mode(t);

    // Validate the whole request before anything changes: a refused delivery
    // must leave a running target and its stand-ins exactly as they were.
    const plan = [];
    for (const [variable, ref] of Object.entries(env)) {
      if (!(t.def.acceptsEnv || []).includes(variable)) {
        throw new BlindfoldError('variable_not_accepted', `Target "${t.name}" does not accept the variable "${variable}".`,
          `It accepts: ${(t.def.acceptsEnv || []).join(', ')}.`);
      }
      const entry = await this.#entry(ref);
      if (entry.kind === 'account' || entry.kind === 'identity') {
        throw new BlindfoldError('not_deliverable', `${ref} is an ${entry.kind === 'account' ? 'account key' : 'owner identity'}. It never leaves Blindfold.`,
          'Provision a scoped api_token and deliver that instead.');
      }
      if (entry.revokedAt) {
        throw new BlindfoldError('revoked', `${ref} was revoked and cannot be delivered.`, 'Provision a new one.');
      }
      const role = this.recipes[entry.service]?.kinds[entry.kind]?.role;
      if (mode === 'proxy' && role !== 'credential' && role !== 'signature') {
        throw new BlindfoldError('not_deliverable', `${ref} cannot be delivered through the gateway.`);
      }
      if (mode === 'proxy' && role === 'signature' && entry.target !== t.name) {
        throw new BlindfoldError('wrong_target', `${ref} was created for target "${entry.target}", not "${t.name}".`,
          `Provision a webhook with target "${t.name}".`);
      }
      plan.push({ variable, ref, entry, role });
    }

    const secretEnv = {};
    if (mode === 'proxy') this.gateway.revokeTarget(t.name);
    for (const { variable, ref, entry, role } of plan) {
      if (mode !== 'proxy') {
        secretEnv[variable] = entry.value;
      } else if (role === 'credential') {
        secretEnv[variable] = this.gateway.grantToken(ref, entry.service, t.name);
      } else {
        secretEnv[variable] = this.gateway.grantWebhook(ref, entry.service, t.name, `http://127.0.0.1:${t.def.port}${t.def.webhookPaths?.[entry.service] ?? t.def.webhookPath}`);
      }
    }
    // The application reaches each provider at a URL Blindfold chooses.
    for (const service of new Set(plan.map((item) => item.entry.service))) {
      const variable = t.def.serviceUrlEnv?.[service];
      if (variable) secretEnv[variable] = mode === 'proxy' ? this.gateway.outUrl(service) : this.config.services[service].baseUrl;
    }
    const started = await processTarget.start(t.name, t.def, secretEnv, this.logsDir, mode === 'proxy' ? this.runDir : null);
    return this.#done('deliver', { target: t.name, env }, {
      target: t.name, ...started, url: `http://127.0.0.1:${t.def.port}`, delivered: Object.keys(env), mode,
      ...(mode === 'proxy' ? { note: 'The application holds local stand-ins only; the real values stay inside Blindfold.' } : {}),
    });
  }

  async targetStatus({ target }) {
    const t = this.#target(target);
    const s = await processTarget.status(t.name, t.def, this.logsDir);
    return { target: t.name, ...s, url: `http://127.0.0.1:${t.def.port}`, log: redact(s.log, await this.#secrets()) };
  }

  async revoke({ ref }) {
    const entry = await this.#entry(ref);
    if (entry.kind === 'account' || entry.kind === 'identity') {
      throw new BlindfoldError('not_revocable', 'Account keys and identities are revoked by the owner, not by the agent.');
    }
    if (entry.revokedAt) return this.#done('revoke', { ref }, { ref, status: 'already_revoked' });
    const recipe = this.#recipe(entry.service);
    await recipe.revoke(entry, await this.#ctx(entry.service));
    await this.vault.set(ref, { ...entry, value: null, revokedAt: new Date().toISOString() });
    return this.#done('revoke', { ref }, { ref, status: 'revoked' });
  }

  async stopTargets() {
    for (const name of Object.keys(this.config.targets || {})) await processTarget.stop(name);
  }
}
