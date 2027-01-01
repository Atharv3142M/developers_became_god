# Roadmap

This page lists what has merged since the stable 1.0.0 release, what has been run and where, and what is still open. A step counts as done only when it has run. Each claim names the system it ran on, and anything that has not run is marked as open.

Updated 2027-01-01. The state of `main` is commit 9bb2ea4. Its full hosted run was still running when this was written.

## Merged since 1.0.0

| Change | What it does | Where it ran |
| --- | --- | --- |
| Formats entry for the daily catalog plan (#124) | Lists `dbg.catalog-maintenance/v1` in `docs/formats.md`, so the format test passes again | Linux, Windows and macOS in CI on `main` |
| Upgrade and rollback check and docs (#120) | Installs the published 1.0.0-rc.1 and 1.0.0 packages and the current build with `npm install --global`, then checks every project file after each step. Adds an "Upgrade and roll back" section. | Linux only. Not run on Windows or macOS. |
| Smoke test waits for a killed owner (#121) | Stops the smoke test from reading a lock left by a process that has not finished exiting yet | Linux, Windows and macOS in CI on the PR head |
| Shared fake GitHub server for the smoke test (from #120) | Moves the test server into one module | Linux, with the smoke test |
| Windows job in the manual reliability workflow (#126) | Adds a Windows run of the upgrade check, with strict PowerShell error handling and a wrong-hash self-test | Only the PowerShell steps were checked, on PowerShell 7.4.6 on Linux. The Windows job has not run yet. |
| Catalog public text (#122), signed-in host steps and plugin checks (#104), maintenance push lease (#123), lint step fix for changed files (#127) and security file v2 format (#119) | Catalog text limits, docs for signed-in hosts, safer maintenance pushes, a fix so the changed-files lint step passes when Biome excludes every changed file, and the v2 security file format and its docs | Each PR's hosted checks passed on its head, and the full offline check passed on the merged result |

## Verified

- **Linux:** the full offline check (`npm run check:full`) on the merged result of each change above.
- **Linux, Windows and macOS, hosted:** the test matrix on `main`. On `9bb2ea4` the macOS job is still running. On `a789e07` every check passed, including macOS.
- **macOS, stale-lock check:** the manual workflow job was run from `main` at 26283ce and passed, as reported by the project coordinator. It has not been run again since.

## Open

- **Upgrade and rollback on macOS and Windows.** The macOS and Windows jobs in the manual workflow have not run from `main` since #126 merged. They must run from `main` before the docs claim either platform.
- **Plugin activation in a signed-in Claude Code and Codex.** Not run. Needs the owner's go-ahead for each account run.
- **Real skill execution in a host, with a harmless test skill.** Not run.
- **Scanner reliability and resumability.** The parallel workers and resumable scans are in progress. Two scanner PRs are in the queue and not merged.
- **Lint and formatting on changed files.** Existing findings in `src/catalog/export.ts`, `src/catalog/validate.ts` and `test/public-text.test.ts` are open. One of them is a `noAssignInExpressions` error on `main`. A cleanup PR is planned.
- **Recommendations.** Still experimental, at about 48% top-1 on the unseen tasks. The 70% target is not reached.
- **Website.** PR 116 is merged into `website` at 424b56f. The deploy needs the owner's Windows PC, and it has not run yet.

## Not planned without the owner

npm publishing, marketplace submissions, paid hosting or runners, a public MCP server, and final privacy or terms text. These need a separate owner decision.
