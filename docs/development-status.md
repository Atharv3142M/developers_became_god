# Development status

Updated 2026-12-29. Pull request descriptions hold the test output for each change.

## On `main`

- `dbg-skills scan`: commit-pinned scanner, dependency observations, reviewed recipes, slice plans and comparisons (#1).
- The skills-only preview plugin and both marketplace manifests.

## In review

| Order | Branch | Change |
| --- | --- | --- |
| 1 | `claude/project-thread-o12bu3` | CI, Node-only packaging and contributor docs |
| 2 | `claude/registry-foundation` | Local registry demo, with crash-safe storage and a stricter read API |
| 3 | `claude/local-lifecycle` | Plan, apply, frozen restore and revert for a project |

`claude/license-evidence` also builds on branch 1. It adds license evidence for each skill and does not depend on 2 or 3.

Older branches: `claude/project-thread-op2zvf` holds the original registry commit, which branch 2 keeps in its history. `claude/project-thread-l8c45t` has the same tree as the merge of #1, so nothing in it is missing from `main`.

## Blocked on the owner

- Choosing a license ([issue #2](https://github.com/Atharv3142M/developers_became_god/issues/2)). Until then there is no public release and no outside code contribution.
- Turning on private vulnerability reporting, so `SECURITY.md` can point to it.

## Not verified

- Codex running an installed skill. That needs a signed-in Codex account.
- Any store submission.
