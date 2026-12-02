# Human-only steps: ask the owner once, at the start

Some steps only a person can do: a captcha, identity verification of a business, entering a payment card. Blindfold does not do them and does not get around them. It moves the stop to the start of the task and makes it one: the agent asks `preflight` what the task will need, and the owner gets one list instead of several stops in the middle of the work.

## What was added

- **Recipes declare human-only steps.** `humanSteps: [{ id, title, why, requiredForScopes, how }]`. The AcmePay recipe declares `business-verification`, required for the new scope `refunds:write`.
- **Tool `preflight`** (`src/tools.mjs`, the eighth tool, listed first). Input `{ services?: string[] }`; without `services` it covers every configured service. For each service it returns `can_do_now` (short strings) and `needs_owner` (`{ id, title, why, how, blocks }`), plus a top-level `summary` (`ready`, or `ask the owner once, now (N items)`) and `needs_owner_count`. It makes no network call and returns no secret value.
- **What `needs_owner` can hold:**
  - a declared human step that is not marked as done (`id` from the recipe);
  - `allow-registration`: no account yet and the service is not in `policy.register`;
  - `connect-identity`: no account yet and no owner identity is connected;
  - `create-account`: no account yet and the recipe has no `register`;
  - `declare-target-for-<kind>`: a webhook kind and no delivery target with a `webhookPath`;
  - `no-recipe`: an unknown service, reported as `{ service, unknown: true, ... }` inside the result, not thrown.
- **Gate in `provision`** (`src/broker/broker.mjs`). A scope listed in `requiredForScopes` of a step that is not done is refused with `needs_owner` before the provider is called; the message names the step, the hint is the step's `how`. After the owner marks the step, the same call reaches the provider. When the agent passes no `scopes`, the default is every allowed scope that does not wait for a step, so a plain `provision api_token` keeps working.
- **Owner's record** (`src/owner-steps.mjs`): `owner-steps.json` in the Blindfold home, `{ "acmepay": { "business-verification": "<ISO time>" } }`, written atomically. `readOwnerSteps(home)`, `markOwnerStep(home, service, id)`, `isStepDone(record, service, id)`. A file that is not valid is an error (`bad_owner_steps`), never "done".
- **Owner's command** (`src/cli/owner-step.mjs`): `list` and `done <service> <id>`. It checks that the recipe declares the step; an unknown service or id prints a message and exits with 1. No master password: it stores no secret. The broker reads the record on every call, so `done` takes effect without a restart.
- **Provider side** (`demo/services/acmepay/server.mjs`): accounts start with `verified: false`; `POST /v1/api-keys` with `refunds:write` on an unverified account answers 403 `verification_required`; `POST /v1/account/verify` (account key) stands in for the verification a person completes in the dashboard. If the owner marks the step without verifying, the recipe turns that 403 into `needs_owner` with the same instructions.
- **Skill**: `preflight` is step 0; a `needs_owner` answer in the middle of the work means "finish the rest and report at the end", not "stop".
- **Tests**: `test/human-steps.test.mjs`, 10 tests.

## What the main session has to add

1. In `src/daemon.mjs`, import `readOwnerSteps` and pass it to the broker. Without this line the broker treats every human step as not done, so `refunds:write` stays refused even after `owner-step done`:

   ```js
   import { readOwnerSteps } from './owner-steps.mjs';
   // ...
   const broker = new Broker({ config, vault, audit, recipes, logsDir: p.logs, gateway, runDir: p.run, ownerSteps: () => readOwnerSteps(home) });
   ```

2. In `package.json`, under `scripts`:

   ```json
   "owner-step": "node src/cli/owner-step.mjs"
   ```

3. Text that still says "seven tools": the comment at the top of `src/daemon.mjs`, `README.md` and `docs/spec.md`. The description of `describe_service` still ends with "Call this first"; `preflight` now says the same, so one of them should change.

4. The recipe file changed, so its sha256 changed. A Blindfold home created before this change answers `recipe_changed` until `npm run setup` is run again. `node demo/run.mjs` builds a fresh home and is not affected.

## Example `preflight` result

From a real run against the AcmePay recipe, an empty vault with a connected identity and a temporary home; `mailer` is a service with no recipe.

```json
{
  "summary": "ask the owner once, now (2 items)",
  "needs_owner_count": 2,
  "services": [
    {
      "service": "acmepay",
      "title": "AcmePay, a payment provider",
      "can_do_now": [
        "register (through the identity provider)",
        "provision api_token with scopes payments:read, payments:write",
        "provision webhook for target shop"
      ],
      "needs_owner": [
        {
          "id": "business-verification",
          "title": "Verify the business with AcmePay (identity documents)",
          "why": "AcmePay requires a verified business before refunds; only a person can pass identity verification",
          "how": "Open the AcmePay dashboard, complete verification, then run: npm run owner-step -- done acmepay business-verification",
          "blocks": "api_token with scope refunds:write"
        }
      ]
    },
    {
      "service": "mailer",
      "unknown": true,
      "can_do_now": [],
      "needs_owner": [
        {
          "id": "no-recipe",
          "title": "Add a Blindfold recipe for \"mailer\"",
          "why": "Blindfold has no recipe for this service, so it can neither register there nor create a secret",
          "how": "Add a recipe module for \"mailer\" under \"recipes\" and \"services\" in the Blindfold configuration and restart the broker. Configured services: acmepay.",
          "blocks": "everything at mailer"
        }
      ]
    }
  ]
}
```

After `owner-step done acmepay business-verification`, the same call for `acmepay`:

```json
{
  "summary": "ready",
  "needs_owner_count": 0,
  "services": [
    {
      "service": "acmepay",
      "title": "AcmePay, a payment provider",
      "can_do_now": [
        "register (through the identity provider)",
        "provision api_token with scopes payments:read, payments:write, refunds:write",
        "provision webhook for target shop"
      ],
      "needs_owner": []
    }
  ]
}
```

## Paragraph for the README

**The owner is asked once, at the start.** Some steps only a person can do: a captcha, identity verification of a business, entering a payment card. Blindfold does not do them and does not get around them. A recipe declares such steps, and the agent calls `preflight` at the start of a task with every service the task will need. The answer says what Blindfold will do by itself and what needs the owner, with instructions for each item, so the owner gets one list when the task is given instead of several stops in the middle. A secret that waits for such a step is refused with `needs_owner` until the owner finishes the step at the provider and runs `npm run owner-step -- done <service> <id>`; everything else goes on meanwhile. In the demo, AcmePay grants the scope `refunds:write` only to a verified business.

## Checked

- `npm test`: 37 tests pass, 10 of them new.
- `node demo/run.mjs` and `BLINDFOLD_VAULT=kdbx node demo/run.mjs`: both end with `PASS`, exit code 0; the tool list shows eight tools.
- The provider by hand on a spare port: `payments:write` unverified 201; `refunds:write` unverified 403 `verification_required`; `payouts:write` 400; `/v1/account/verify` without a key 401, with the key 200; `refunds:write` after that 201.

## Not verified, not done

- The owner's record is not a security barrier. The command needs no password, so an agent that can run shell commands as the owner could mark a step itself. The skill and the `needs_owner` message forbid it, and the real check is the provider, which keeps refusing until the person has done the step. Protecting the record (for example by signing it with the master password) is not done.
- `preflight` and the gate were not run through a live daemon and the MCP server: the daemon does not pass `ownerSteps` yet, and the demo does not call the tool. The tests call the broker and the tool's `run` directly.
- The provider's gate has no automated test; it was checked by hand as listed above.
- The recipe's mapping of the provider's 403 `verification_required` to `needs_owner` was not exercised end to end.
- The owner's command was run on macOS only. It uses Node built-ins and `path.join`, nothing platform-specific.
- A human step can gate scopes only. A step that gates a whole secret kind or the registration itself (a captcha at sign-up, a card before any token) is not modelled yet; the place for it is a second field next to `requiredForScopes`, read by the same two broker methods.
- `preflight` says what the recipe allows; it does not call the provider, so it cannot know that the provider would refuse for another reason.
