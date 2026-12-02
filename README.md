# Uniqore.ai: Claude Code Build Day Astana

Team repository for Claude Code Build Day Astana, 2 December 2026. Each project lives in a folder named after its track.

<!-- projects -->
| Track | Project | How to run and check |
|---|---|---|
| Everyday | [Blindfold](Everyday/) | [Everyday/README.md](Everyday/README.md) |

**Blindfold** is a secrets manager for AI coding agents: an MCP server through which an agent signs up for a service, creates tokens and webhooks and connects them to the application, without stopping to wait for a human and without ever seeing a secret value. The main demonstration runs against local services that speak the real protocols and needs no network; `npm run demo:real` runs the chain against one real service on the internet (mail.tm). To check it: `cd Everyday`, `npm install`, `npm run demo`.

## Repository layout

- `Everyday/`: the project, with its own README (what it does, how to install, run and check it, how Claude Code was used).
- `CLAUDE.md`: the working rules Claude Code followed in this repository.

## Team

Roman Baranov ([@rbaranov](https://github.com/rbaranov)), solo.
