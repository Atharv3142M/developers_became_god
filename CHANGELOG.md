# Changelog

1.0.0-rc.1 is a preview on GitHub. It is not on npm or in a plugin directory.

## Unreleased (after 1.0.0)

- The busy-lock message no longer suggests deleting the lock. It says to wait and points to "Stale lock recovery" in `docs/project.md`. Version 1.0.0 printed "If none is running, delete ...". See the known limit in `docs/project.md`.

## 1.0.0 (not released yet)

- Locks: a dead owner's lock is recovered, and a live owner keeps its lock against other processes. Checked in CI on Linux, Windows and macOS, and on a Windows PC. The limits are in the release notes.
- Installer guards: a manifest or an applied plan refuses what it should. A shared file that differs only in letter case is refused across sources.
- Host evidence: Codex 0.149.1 on Windows, from manual host calls.
- The DBG mark (Pinned D) and its icon exports.
- `dbg-skills plan`, `apply`, `impact`, `doctor` and the Passport read saved security reports. A plan now has a `security` field, so plans made before this version must be made again.
- `dbg-skills explain`: which other skills of its pack a skill needs, why, and whether it can be installed without the rest.
- `dbg-skills security`: static analysis of one skill and everything it needs, with NVIDIA SkillSpector 2.14.0 as an optional scanner that you install yourself. A missing, failed or partial scan never counts as a pass.
- `dbg-skills recommend` finds the right skill about twice as often on unseen tasks: 18 of 47, before 9 of 47. It put a wrong skill first in 5 of them, as before.
- `dbg-skills recommend` is experimental. On `held-out-4`, measured on the 597-skill snapshot, it put the right skill first in 48% of requests with a fitting skill, and answered 2 of 30 requests where nothing fits. It is not production-grade. See [Evaluation](docs/evaluation.md).
- The MCP server and the read API have limits for each caller, health checks and an orderly stop, for use behind a proxy. Every successful tool answer starts with a notice that its text is untrusted.
- A hosting setup in `deploy/`, tried behind a TLS proxy on one machine, and `scripts/staging-check.ts` to check it. Nothing is online.
- `npm run catalog` writes the public catalog as one checked file, `dbg.catalog/v1`.
- `dbg-skills recover` also removes a half-written lock file from the project folder.
- CI installs the packed npm package on Linux, Windows and macOS, uses every command and stops it at each step of a change.
- The README starts with installing a skill.

## 1.0.0-rc.1

- Notices for the third-party text in the demo data, shipped with the npm package, and a [record of where the files come from](docs/provenance.md).
- Security reports go through GitHub's private vulnerability reporting.
- A file that a host would load as a skill, but that the plan or the lock doesn't name, is refused.
- File names that Windows or macOS can't hold, or would merge into one, are refused on every system.
- A restore that has to stop halfway puts everything back.

- `dbg-skills plan` and `list` show license evidence for each skill, and the lock keeps a summary. Older locks still load.
- `dbg-skills license`: license evidence for each skill at one commit, as `dbg.license/v1`.
- The repository, the plugin and the npm package are licensed under Apache-2.0.
- `npm run package:npm` compiles an installable npm package into `dist/npm/`. It is not published.
- `dbg-skills registry` keeps its data in the current folder by default. It used to be the repository folder.
- A draft recipe for the Superpowers v7.1.0 skills, in `recipes/`. A recipe can name the skill versions it was reviewed at, and its rules are not used for other versions.
- A file that starts with `#!` counts as a script, even without a script extension or an executable bit.
- `dbg-skills` project commands: `init`, `plan`, `apply`, `restore`, `revert`, `recover`, `list`, `check` and `doctor`, for Claude Code and Codex.
- `dbg-skills passport`: everything known about one skill at one commit in one document, with static checks for lines worth reading.
- A skill file whose name hides or reverses text can't be installed, and project commands print such characters as codes. Before, a script could look like an image in a plan.
- The GitHub client refuses redirects to another host.
- `dbg-skills registry license` stores license evidence for ingested commits. The catalog shows it, and search can filter by license or evidence status.
- `npm run eval:retrieval`: a benchmark of 48 tasks that measures how well a ranking finds the right skill.
- `npm run demo`: a local registry and catalog with immutable versions, a change feed, version diffs and a read API.
- JSON Schemas for the settings, the lock and recipes, rules for how formats change, runbooks, and an example client for the read API.
- `npm run demo:lifecycle` runs install, restore, update and undo offline. `npm run release:check` builds everything twice and writes checksums.
- `dbg-skills mcp`: a read-only MCP server for the local catalog, for protocol version 2026-07-28 and older clients.
- `dbg-skills mcp --port` answers over HTTP on loopback, for a TLS proxy. No public server exists.
- `npm run package -- --mcp-url` also makes a separate catalog plugin that points at a hosted server. The archives now hold a README and a draft icon.
- `dbg-skills registry intake` keeps a registry up to date from a list of sources, with retries and respect for GitHub's rate limit. `dbg-skills registry withdraw` hides a source.
- Catalog search is much faster with many skills.
- `dbg-skills impact`: what a saved plan changes about each skill, and whether to look closely.
- `dbg-skills verify` and the `actions/verify` GitHub action: check a repository against its lock, offline and without a token.
- `dbg-skills recommend`: suggests at most two skills from the local catalog for a task in plain words, or none, and says why. It works offline and changes nothing.
- `dbg-skills trust`: accept signed lists of approved and revoked skills. A revoked skill can't be planned, applied, restored or brought back by `revert`. DBG publishes no such list yet.
- `dbg-skills import` lists skills installed with `npx skills` or `gh skill` and suggests plans that would replace them. It changes nothing.
- Registry storage survives an interrupted write and allows one writer at a time.
- The registry checks every field of a scan that it shows before storing it. A damaged scan used to be stored and then broke the catalog.
- A file full of repeated brackets or blank lines no longer stalls a scan or a plan.
- Damaged recipes and locks, and upstream folders named like `constructor`, no longer cause a crash. A lock with a list in place of a commit is refused.
- CI on Linux, Windows and macOS with Node.js 22, 24 and 26.
- `npm run package` no longer needs Python. The archives are byte-identical on every platform.
- `dbg-skills scan`: commit-pinned GitHub scanner with `dbg.scan/v1` output (#1).
- The Plan Project Skills preview plugin for Claude and Codex.
