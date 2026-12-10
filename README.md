# Uniqore.ai: Claude Code Build Day Astana

> **This is an archive.** Blindfold was built here in five hours at Claude Code Build Day Astana on 2 December 2026 and took second place. Development continues in [rbaranov/blindfold](https://github.com/rbaranov/blindfold).


Team repository for Claude Code Build Day Astana, 2 December 2026. Each project lives in a folder named after its track.

<!-- projects -->
| Track | Project | How to run and check |
|---|---|---|
| Everyday | [Blindfold](Everyday/) | [Everyday/README.md](Everyday/README.md) |

## Blindfold: a secure password and secrets manager for AI agents

**The problem.** My Claude Code agents write, test and release software on their own. Then they stop and wait for me: "sign up for this service", "create an API key", "create the webhook", "put the token on the server". I do each step by hand while the agents wait.

**With Blindfold** the agent does these steps itself, through MCP: it signs up for the service, creates the token and the webhook and connects them to the application. It never sees a secret value, and neither does the application, which holds local stand-ins behind a gateway. I am needed once: to create the vault, connect my identity and list the services the agent may register with.

Check it in a minute, with no accounts and no network:

```bash
cd Everyday
npm install
npm run demo
```

- `npm run attack`: a hostile process of the same user tries 17 ways to get a secret; 0 exposed.
- `npm run demo:real`: the same steps (sign-up, token, delivery, use, revoke) against a real service on the internet (ntfy.sh); needs a connection.
- The demo video, the design and how Claude Code built the project: [Everyday/README.md](Everyday/README.md).

## Repository layout

- `Everyday/`: the project, with its own README (what it does, how to install, run and check it, how Claude Code was used).
- `CLAUDE.md`: the working rules Claude Code followed in this repository.

## Team

Roman Baranov ([@rbaranov](https://github.com/rbaranov)), solo.
