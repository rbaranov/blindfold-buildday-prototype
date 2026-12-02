# Blindfold project

This folder contains Blindfold, an MCP server that lets a coding agent obtain and use secrets without seeing them, plus a local demonstration (`demo/`: an identity provider, a payment provider, an e-mail provider, a shop).

When a task here needs an account at a service, an API token, a webhook secret, or a secret in an application's environment, use the `blindfold` MCP tools: call `preflight` first, then `describe_service`, `register`, `provision`, `deliver`, `target_status`, `revoke`. Do not ask the human to create or paste credentials, do not read `~/.blindfold`, and do not put secrets into files. Reply in English.
