# Working rules for this repository

This is a hackathon repository: Claude Code Build Day Astana, 2 December 2026, competitive part 14:00 to 19:00 Astana time. The jury judges the state of `main` on origin at 19:00 and reads the commit history. These rules take priority over personal defaults for the duration of the event.

## What the jury scores

1. **A working solution.** The main scenario runs from start to finish on realistic input. No stubs, no mocked responses presented as real, no manual step that is not in the README.
2. **Technical quality.** The project starts from its README with nobody from the team present, survives typical bad input, and does what its description says.
3. **Use of Claude Code.** How well Claude Code was used and how its output was verified; whether the project leans on what the current model does well; whether it fits its track.
4. **Value.** Who benefits and what improves compared with how they do it today.
5. **A clear demo video**, two minutes at most: the track, the problem, Claude's contribution.

Weights: 30, 20, 20, 15, 15. No deployment is expected: the jury runs the project locally, step by step from the README.

## Rules that follow

- **One main scenario first.** Get it working end to end before anything else. A second feature starts only after `../harness/verify-clean-clone.sh` passes for the first.
- **Every external input is checked**: empty, wrong type, too large, service unavailable. The user sees a message that says what to do, never a stack trace.
- **Checkable without personal accounts.** Anything that needs a key reads it from the environment, is listed in `.env.example`, and the README says where reviewers get demo access. Secrets never enter the repository; `../harness/checkpoint.sh` refuses to commit them.
- **The README is the test.** Install and run commands live in the README's `bash` blocks, and `../harness/verify-clean-clone.sh <Track>` executes exactly those in a fresh clone with an empty home directory. If it needs a step that is not written there, the README is wrong.
- **Branch, commits, pull request, merge.** Nothing is committed to `main` directly. `../harness/checkpoint.sh "<what changed and why>"` commits on a work branch (it creates one when run on `main`) and pushes it; run it after every working step. When the step works, `../harness/land.sh "<PR title>" "<how it was checked>"` opens the pull request, merges it with a merge commit and returns to an updated `main`.
- **Land often.** Only `main` at 19:00 is judged, so a branch lives for one working step, half an hour at most. Work that is not merged does not exist for the jury.
- **Spec before code.** `<Track>/docs/spec.md` states what is built, for whom, how it is structured and the step-by-step check. It is written before the first line of the product and updated when the plan changes.
- **Helper scripts are not part of the project.** `../harness/` sits next to the repository on the build machine and is never copied in: all code in this repository is written during the event.
- **Record the work as it happens.** After each step add a row to `<Track>/docs/claude-code-log.md`: what Claude Code did, which capability, how the result was checked. Include the cases where the output was wrong and how that was caught: the README must give 2 or 3 examples of where Claude Code helped and what had to be corrected.
- **Everything is written from scratch during the event.** No code, text or documents are taken from earlier projects, and none are referred to. Reused ideas are re-derived here; reused libraries are declared.
- **Declare everything third-party**: libraries, models, datasets, templates, with license, in the project README. Undeclared components are grounds for disqualification.
- **Project code lives in the track folder.** Each project folder is self-contained: its own dependencies, its own README.
- **Repository text is in English**: the jury is international.

## Time

- 16:30 first `../harness/verify-clean-clone.sh <Track>` run.
- 18:00 feature freeze: from here only fixes, README, demo video.
- 18:30 `../harness/final-check.sh demo.mp4` and `../harness/verify-clean-clone.sh <Track>`.
- 18:45 last `../harness/land.sh`. Nothing merged after 19:00 counts.
