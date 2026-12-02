---
name: blindfold
description: Use whenever a task needs an account at an external service, an API token or key, a webhook, or a secret in an application's or server's environment. Do the step yourself through the Blindfold MCP tools instead of stopping to ask the human.
---

# Blindfold: get secrets without stopping and without seeing them

When the work needs a credential, do not ask the human to sign up, create a key or paste a token. Use the `blindfold` MCP server.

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
- If a tool answers with an error, read its `hint`. Stop and ask the human only when the hint says the owner must act (for example a service that is not on the owner's list).
