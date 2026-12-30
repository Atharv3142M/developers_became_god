# Development status

Updated 2026-12-29. Pull request descriptions hold the test output for each change.

## On `main`

- `dbg-skills scan`: commit-pinned scanner, dependency observations, reviewed recipes, slice plans and comparisons (#1).
- The skills-only preview plugin and both marketplace manifests.
- CI on three operating systems, Node-only packaging and contributor docs (#3).
- A local registry and catalog with crash-safe storage and a read API (#4).
- `dbg-skills` project commands: plan, apply, frozen restore, revert and recovery (#5).
- A compiled npm package, not published (#6).
- License evidence for each skill, as `dbg.license/v1` (#7).
- The Apache-2.0 license (#8).
- License evidence in install plans and the lock (#9), and in the registry and its search (#10).
- A draft recipe for the Superpowers v7.1.0 skills (#11). An AI agent wrote it and no person has confirmed it.
- `dbg-skills import`, a read-only preview for skills installed with `npx skills` or `gh skill` (#12).

## In review

- `claude/fuzz-tests` (#13): refuses damaged scans, recipes and locks, with fuzz tests.
- `claude/macos-ci` (#14): one macOS CI job for all Node.js versions.
- `claude/skill-passport`: `dbg-skills passport` with static checks.

Older branches: `claude/project-thread-op2zvf` holds the original registry commit, which #4 keeps in its history. `claude/project-thread-l8c45t` has the same tree as the merge of #1, so nothing in it is missing from `main`.

## Blocked on the owner

- Confirming the Superpowers recipe.
- Approving a first release, including whether to publish to npm.
- Turning on private vulnerability reporting, so `SECURITY.md` can point to it.

## Not verified

- Codex running an installed skill. That needs a signed-in Codex account. Codex does list it.
- Either host on Windows or macOS with a skill installed by `dbg-skills`. CI covers the file operations there.
- `npm run test:live`. It could not reach GitHub's API without hitting the anonymous rate limit. Run the **Live scan** workflow on `main`.
- Any store submission.

## Next

1. Signed snapshots and a revocation list, with a local test key only.
2. An evaluation harness with fixtures, and a first benchmark set.
3. A threat model document.
