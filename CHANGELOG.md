# Changelog

Nothing has been released yet. Version 0.1.0 in the manifests is a preview.

## Unreleased

- `dbg-skills license`: license evidence for each skill at one commit, as `dbg.license/v1`.
- The repository, the plugin and the npm package are licensed under Apache-2.0.
- `npm run package:npm` compiles an installable npm package into `dist/npm/`. It is not published.
- `dbg-skills registry` keeps its data in the current folder by default. It used to be the repository folder.
- `dbg-skills` project commands: `init`, `plan`, `apply`, `restore`, `revert`, `recover`, `list`, `check` and `doctor`, for Claude Code and Codex.
- `npm run demo`: a local registry and catalog with immutable versions, a change feed, version diffs and a read API.
- Registry storage survives an interrupted write and allows one writer at a time.
- The registry checks every field of a scan that it shows before storing it. A damaged scan used to be stored and then broke the catalog.
- A file full of repeated brackets or blank lines no longer stalls a scan or a plan.
- Damaged recipes and locks, and upstream folders named like `constructor`, no longer cause a crash. A lock with a list in place of a commit is refused.
- CI on Linux, Windows and macOS with Node.js 22, 24 and 26.
- `npm run package` no longer needs Python. The archives are byte-identical on every platform.
- `dbg-skills scan`: commit-pinned GitHub scanner with `dbg.scan/v1` output (#1).
- The Plan Project Skills preview plugin for Claude and Codex.
