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

Older branches: `claude/project-thread-op2zvf` holds the original registry commit, which branch 2 keeps in its history. `claude/project-thread-l8c45t` has the same tree as the merge of #1, so nothing in it is missing from `main`.

## Blocked on the owner

- Choosing a license ([issue #2](https://github.com/Atharv3142M/developers_became_god/issues/2)). Until then there is no public release and no outside code contribution.
- Turning on private vulnerability reporting, so `SECURITY.md` can point to it.

## Not verified

- Codex running an installed skill. That needs a signed-in Codex account. Codex does list it.
- Either host on Windows or macOS with a skill installed by `dbg-skills`. CI covers the file operations there.
- `npm run test:live`. It could not reach GitHub's API without hitting the anonymous rate limit. Run the **Live scan** workflow after #3 merges.
- Any store submission.

## Next

1. Build JavaScript for an npm package. Node.js does not run TypeScript from inside `node_modules`, so a published `dbg-skills` needs compiled files.
2. Collect license evidence in the scanner (`dbg.scan/v2`), then filter by it in the registry.
3. Write reviewed recipes for the Superpowers skills, so a real multi-skill slice can be installed.
4. Read `skills-lock.json` and GitHub CLI skill metadata for migration previews.
