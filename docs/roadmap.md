# Roadmap

This page says what DBG does now, what version 1.0.1 will bring, what comes after, and what is not planned. Each item says what has been tested and where. Items are not dated, and nothing here is a promise.

## What works now (1.0.0)

- `dbg-skills` project commands: plan, apply, restore, revert, recover, verify, doctor, list, check, impact and explain. Tested on Linux, Windows and macOS.
- A commit-pinned scanner, license evidence, Skill Passports with static checks, and a local read-only MCP server for the catalog.
- `dbg-skills recommend`. It is experimental: about 48% top-1 on unseen tasks.
- A public catalog site at https://atharv3142m.github.io/developers_became_god/

## Version 1.0.1: reliability

The goal of 1.0.1 is to make the existing commands safer to run and easier to recover from.

- **Stale lock recovery.** The busy message tells you to wait, and never to delete the lock. The recovery steps are in the [project guide](project.md#stale-lock-recovery). Tested on Linux, and on Windows and macOS in CI.
- **Upgrade and rollback.** The [upgrade guide](project.md#upgrade-and-roll-back) covers installing a release file and going back to an older one. The upgrade steps passed on Windows and macOS in run 53181155214 (from `main` at 4e2cd4e). The macOS stale-lock job and the signed-in host tests are still to come.
- **Installation and documentation.** Clearer install and upgrade steps, and a note on what was tested on each system.
- **Plugin checks.** Plugin activation in a signed-in Claude Code and Codex has not been tested yet. Until it is, the plugin is not claimed to work in either host.
- **Real skill execution.** Running a harmless test skill in a host has not been tested yet.

## Next

- **Faster, resumable scanning.** A bounded worker pool, scans that can resume after an interruption, and reuse of reports that are still valid. The full catalog is scanned today in one pass, which is slow.
- **Daily catalog maintenance.** A scheduled update of the catalog, run on free infrastructure, that rescans only what changed.
- **Security Center.** Per-provider coverage of the catalog, with counts of completed, partial, failed and pending scans, and which scanner version produced them.
- **Recommendation quality.** The target is 70% top-1 on a held-out evaluation, measured without tuning against that set. Today it is about 48%, so `recommend` stays experimental until the target is reached.
- **Tested hosts.** More host tests, including signed-in runs, as they can be done within the accounts' existing use.

## Community

- Contributor onboarding, source submission templates, and maintainer review guidelines are in the repository.
- Security reports go through GitHub's private reporting.

## Not planned for now

- Publishing to npm.
- Submitting to plugin marketplaces.
- A public MCP server.
- Paid hosting, paid runners or paid APIs.
