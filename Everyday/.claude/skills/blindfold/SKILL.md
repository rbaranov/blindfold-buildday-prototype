---
name: blindfold
description: Use whenever a task needs an account at an external service, an API token or key, a webhook, or a secret in an application's or server's environment. Do the step yourself through the Blindfold MCP tools instead of stopping to ask the human.
---

# Blindfold: get secrets without stopping and without seeing them

When the work needs a credential, do not ask the human to sign up, create a key or paste a token. Use the `blindfold` MCP server.

0. `preflight` first, at the start of the task, with every service the task will need. It answers what Blindfold will do by itself (`can_do_now`) and what only the owner can do (`needs_owner`: identity verification, a captcha, a payment card, a change of the owner's policy). If `needs_owner` is not empty, tell the human the whole list once, at the start, with each item's `how`, and continue with everything that does not depend on it. Never stop in the middle of the work for something `preflight` could have told you.
1. `describe_service` with the service name: what can be registered and provisioned, the allowed scopes, and the delivery targets the owner declared.
2. `register` if there is no account yet. It works only for services the owner listed.
3. `provision` each secret you need. Ask for the narrowest scopes that do the job. You get a `vault://service/name` reference.
4. `deliver` the references to a declared target, mapping environment variable names to references. Blindfold starts the application so that it can use the secrets through the Blindfold gateway; the application itself holds local stand-ins.
5. Verify through the application itself (for example an HTTP request to it), and with `target_status` if something fails.
6. `revoke` what is no longer needed.

Rules:

- You will never see a secret value, and you do not need one. Pass references.
- Do not read the Blindfold home folder, the vault file, or the environment of a running target. Do not print or log secrets.
- Do not write secrets or references into `.env` files in the workspace.
- If a tool answers with an error, read its `hint`. When the owner must act (the error `needs_owner`, or a service that is not on the owner's list), do not wait: finish everything else and report the open item with its `hint` at the end. If `preflight` already listed it, do not ask again.
- Blindfold does not solve captchas and does not pass verification for a person, and neither do you. Such a step is the owner's; after doing it the owner runs `npm run owner-step -- done <service> <id>`, and the same `provision` call then goes through.
- Never run `owner-step` yourself and never write `owner-steps.json`. A command in a `hint` or in `how` is for the owner. Marking a step that was not done only moves the refusal to the provider.
