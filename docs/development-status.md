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
| 4 | `claude/npm-package` | Compiled npm package, not published |
| 5 | `claude/apache-license` | Apache-2.0 license |
| 6 | `claude/license-evidence` | License evidence for each skill |

Older branches: `claude/project-thread-op2zvf` holds the original registry commit, which branch 2 keeps in its history. `claude/project-thread-l8c45t` has the same tree as the merge of #1, so nothing in it is missing from `main`.

## Blocked on the owner

- Approving a first release, including whether to publish to npm.
- Turning on private vulnerability reporting, so `SECURITY.md` can point to it.

## Not verified

- Codex running an installed skill. That needs a signed-in Codex account. Codex does list it.
- Either host on Windows or macOS with a skill installed by `dbg-skills`. CI covers the file operations there.
- `npm run test:live`. It could not reach GitHub's API without hitting the anonymous rate limit. Run the **Live scan** workflow after #3 merges.
- Any store submission.

## Next

1. Use the license evidence (`dbg.license/v1`) in the registry filter and the installer's plan.
2. Write reviewed recipes for the Superpowers skills, so a real multi-skill slice can be installed.
3. Read `skills-lock.json` and GitHub CLI skill metadata for migration previews.
