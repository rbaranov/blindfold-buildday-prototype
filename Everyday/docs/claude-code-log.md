# How Claude Code was used: Blindfold

A running record, one row per working step, written as the step finishes. It feeds the "How we used Claude Code" section of the README and the demo video.

| Time | What Claude Code did | Capability used | How the result was checked | Commit |
|---|---|---|---|---|
| 15:00–15:10 | Turned the idea into an expected result: what a judge runs and sees, a table against the five criteria, scope, time plan | Long-context planning, web search for existing tools, a second-opinion review of its own plan | The review found three holes (see below); the plan was corrected before any code | – |
| 15:05 | Probed whether a pure-JavaScript library can create and reopen a KeePass (KDBX) file after `npm install --ignore-scripts` | Throwaway experiment outside the repository | Round trip passed, wrong password rejected; but the library is unmaintained since 2022 and installs with a high-severity audit warning. Decision: own encrypted file, vault interface for the rest | – |
| 15:30–15:45 | Design discussion with the owner, one question at a time: what proves the claim, where the agent may register, what to build first, what the README admits | Structured interview with a recommended answer for each question | Six decisions recorded; two of the model's proposals were rejected by the owner (see below) | – |
| 15:46 | Scaffolded the track folder, wrote the spec before code | Git workflow through pull requests | PR #1 merged | 428e70a |
| 15:47–15:54 | Wrote the vault, the broker, the AcmePay recipe, the process delivery target, the MCP server, the local AcmePay and shop services, and the demo script | Multi-file code generation in one pass (about 1,200 lines) | `npm run demo` passed on the first run: paid order, forged webhook rejected, revoked token refused, leak scan 0 with a planted leak caught | this PR |
| 15:56–16:02 | Added AcmeID (OpenID Connect provider with PKCE, RS256 ID tokens, JWKS), sign-up through it in AcmePay, and the `register` tool with the owner's allow-list | Multi-file change planned from the spec; standard protocol written from memory | `npm run demo`: `register` returns `registered`, the rest of the scenario still passes, leak scan now covers 4 values | this PR |

## Results Claude Code got wrong and how it was caught

- **It narrowed the product to what was easy.** The first design had the human paste one account key per service and limited the promise to "services with a token API". The owner rejected it: the whole point is that development does not stop. Registration by the agent went back into the main scenario, bounded by a list of allowed services.
- **Its plan promised a feature its scope had cut.** The demo output and the security answers relied on `revoke`, while the tool list did not have it and the time plan dropped it. A second-opinion review of the plan caught it; `revoke` became part of the mandatory set.
- **A stale webhook URL.** The first scenario registered the webhook before the shop started on a port chosen at start, so the registered URL would have pointed nowhere. Caught in review before coding; ports are now fixed once at setup.
- **Misread criterion.** It counted the demo session as evidence for "use of Claude Code"; the criterion is about how the project was built. Corrected by the owner; the examples come from this log.
