# 5. Run SkillSpector as an optional separate program

**Status:** accepted, 2026-12-31. SkillSpector 2.14.0 was tried on synthetic skills, on Linux only.

[NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector) finds far more patterns than DBG's own line checks. It is a Python program with 74 dependencies, about 223 MB. DBG has no runtime dependencies and should keep working without it.

**A program that the user installs.** `dbg-skills security` starts it, reads its JSON and writes a `dbg.security/v1` report. DBG never installs it and ships none of it. The built-in checks stay the default. NVIDIA has no part in DBG.

**One file may start a program.** `src/security/process.ts` is the only file in `src/` that does, without a shell, and only the SkillSpector provider imports it. The scanner, registry, installer and MCP server can't reach it. A test checks each of these.

**One version.** The report format has no version number of its own, so DBG accepts 2.14.0 only. Another version counts as unavailable. The version is what the program says about itself. The [lock file](../../test/fixtures/security/skillspector-2.14.0.lock.txt) has a hash for every package. It comes from upstream's `uv.lock` at tag v2.14.0, commit `507556b02a3025923859f9e6bc3b539d46ef8c4e`.

**No model and no lookup.** The options are `scan --no-llm --format json --fail-on-incomplete`. `--no-llm` alone still sends dependency names to `api.osv.dev`. Setting `SKILLSPECTOR_OSV_DB_PATH`, even to an empty folder, stops that. DBG always sets it, passes none of the user's environment and refuses a report that does not confirm both.

**A surprise is never a pass.** These facts from real runs shaped the checks:

- `is_complete` can be true although a binary file was skipped. DBG calls that partial.
- The recommendation can be `SAFE` for a dependency with a high-severity advisory. DBG shows the recommendation and does not act on it.
- Exit code 1 means a critical finding, a score over 50 or an incomplete scan. DBG checks that the code fits the report.
- Some checks run only when `SKILL.md` is at the top of the folder. DBG scans each skill folder, and the whole tree as well when a shared file lies outside them.
- The report must list exactly the files that DBG staged, with their sizes.

**Not a sandbox.** DBG limits time and output, not memory, processor or network access. A portable sandbox would need a container or one mechanism per system. The [guide](../security-scanning.md#limit-what-the-scanner-can-do) shows a wrapper for Linux instead.

If a later version can't be checked this way, the fallback is to import a report that the user made.
