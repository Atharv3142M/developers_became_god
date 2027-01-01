# Developers Became God

![Developers Became God: a D with a pin, and the tagline Discover better skills. Know what you install.](brand/png/readme-banner.png)

Install coding-agent skills into a project the way a package manager installs libraries: pinned to exact bytes, shown before anything is written, the same on every machine, and easy to undo. Lists installed skills in Claude Code and Codex, on Linux, Windows and macOS. One skill was run in Claude Code, in a single manual run on Linux on 29 December 2026. No evidence file was saved, and that run does not show general runtime compatibility.

**Status: 1.0.0 is the stable release on GitHub. It is not on npm.** See the [release notes](https://github.com/Atharv3142M/developers_became_god/releases/tag/v1.0.0). The preview 1.0.0-rc.1 is also on GitHub. Everything below works from a clone. The catalog website is live at https://atharv3142m.github.io/developers_became_god/. There is no npm package, and file formats are versioned.

**Main limits:**

- `recommend` is experimental: the top suggestion was right for 48% of requests with a fitting skill on held-out-4. The 70% goal is not met.
- No security scan is complete for the catalog. A missing scan is reported as missing, never as a pass.
- SkillSpector is optional, runs on Linux only, and has no results for the catalog.
- Upgrades and rollbacks were not tested on macOS. A rare macOS stale lock needs the steps in the [project guide](docs/project.md#stale-lock-recovery).
- No skill was run from the plugin files in a real host.

The [release notes](docs/release-notes.md) have the full list.

DBG does not tell you that a skill is safe. It shows you what a skill contains and what nobody has checked.

## Install a skill

You need Node.js 22.18 or later. There are no other packages to download.

```sh
git clone https://github.com/Atharv3142M/developers_became_god
npm install --global ./developers_became_god
```

Then, in your project:

```sh
dbg-skills init
dbg-skills plan Atharv3142M/developers_became_god --ref main --skill plan-project-skills --output plan.json
dbg-skills apply plan.json
```

`plan` lists every file and changes nothing. `apply` does exactly what the plan says, or refuses. Commit `dbg-skills.json` and `dbg-skills.lock.json`, and your team gets the same files.

| To | Run |
| --- | --- |
| Put the locked files back, on any machine | `dbg-skills restore` |
| Undo the last change. Files you edited are kept. | `dbg-skills revert` |
| See whether upstream moved | `dbg-skills check` |
| Check the project against its lock in CI | `dbg-skills verify` |

The [guide](docs/project.md) covers updates, conflicts, recovery and what was tested in each host. To upgrade or go back to an older release, see [Upgrade and roll back](docs/project.md#upgrade-and-roll-back). To watch the whole cycle offline first, run `npm run demo:lifecycle` in the clone.

## Look before you install

```sh
dbg-skills passport <owner/name> --ref <ref> --skill <name>
dbg-skills explain <owner/name> --ref <ref> --skill <name>
```

[`passport`](docs/skill-passport.md) shows license evidence, scripts, suspicious lines and what nobody has checked. [`explain`](docs/pack-doctor.md) shows which other skills of a pack it needs, and why. Both read one commit as data and run nothing from it.

[`dbg-skills security`](docs/security-scanning.md) checks a skill and everything it needs for dangerous patterns. It can also use NVIDIA SkillSpector, if you install it yourself.

## Find a skill

```sh
npm run demo
```

This opens a small local catalog at http://127.0.0.1:4173/ with skills from three repositories. It needs no account and no network. After that:

- `dbg-skills recommend "<task>"` suggests at most two skills for a task, or none when nothing clearly fits. See [Recommendations](docs/recommendations.md).
- `dbg-skills mcp` lets your agent search the catalog, read-only. See [MCP server](docs/mcp.md).
- `dbg-skills registry intake` follows more repositories that you list. See [Local registry](docs/registry.md).

## Use the planning skill as a plugin

The repository is also a plugin marketplace with one skill, **Plan Project Skills**. It recommends a short list of skills for a project, or compares one skill with its full plugin.

Claude Code, from a session:

```text
/plugin marketplace add Atharv3142M/developers_became_god
/plugin install developers-became-god@developers-became-god
/developers-became-god:plan-project-skills
```

Codex, from a terminal:

```sh
codex plugin marketplace add Atharv3142M/developers_became_god
codex plugin add developers-became-god@developers-became-god
```

[Distribution](docs/distribution.md) has the steps for Claude's Plugins page and ChatGPT workspaces.

## Learn more

- [All documents](docs/README.md), with what works now and what is planned
- [Release notes](docs/release-notes.md), with the known limits and what was not tested
- [Threat model](docs/threat-model.md), and how to [report a security problem](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

Licensed under the [Apache License 2.0](LICENSE). Skills you install with it keep their own licenses. The demo catalog holds short pieces of two MIT-licensed projects and of DBG itself, listed in the [notices](THIRD_PARTY_NOTICES.md).
