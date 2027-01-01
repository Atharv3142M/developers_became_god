# Release notes for 1.0.0

1.0.0 is prepared but not tagged. It is published only after the owner approves it. The preview [1.0.0-rc.1](https://github.com/Atharv3142M/developers_became_god/releases/tag/v1.0.0-rc.1) is on GitHub, and this release is its successor.

DBG installs coding-agent skills into a project the way a package manager installs libraries. It pins exact bytes, shows every change before it makes it, puts the same files back on another machine, and undoes a change without touching your edits. It works with files for Claude Code and Codex.

## Install

You need Node.js 22.18 or later.

1. Download the `.tgz` file and `SHA256SUMS` from this release, and compare the checksum.
2. Run `npm install --global ./atharv3142m-developers-became-god-1.0.0.tgz`. There are no other packages to download.
3. In a project, run `dbg-skills init` and follow the [guide](project.md).

The two `.zip` files are the skills-only plugins for Claude and for OpenAI hosts. They are not in a plugin directory. On a Windows PC they were installed, listed and uninstalled in isolated Claude Code 2.1.358 and Codex 0.149.1 setups. The package installs; that is the claim. The skills were not run in a host.

## What changed since 1.0.0-rc.1

- **Locks:** a dead owner's lock is recovered. A live owner keeps its lock against other processes. This is checked in CI on Linux, Windows and macOS, and on a Windows PC.
- **Installer guards:** a manifest or an applied plan refuses what it should. A shared file that differs only in letter case is refused across sources.
- **Host evidence:** Codex 0.149.1 on Windows, from manual host calls. See [host testing](host-testing.md).
- **Brand:** the DBG mark, with its icon exports.
- **Plans:** `dbg.plan/v1` has a `security` field. A plan made by 1.0.0-rc.1 must be made again.

## What you can do

- **Install, restore, update and undo** skills from public GitHub repositories.
- **See what you are getting:** license evidence, scripts and other abilities, required skills, and lines worth reading.
- **See what an update changes** before you apply it, and check a repository against its lock in CI.
- **Search a catalog on your own machine**, in a page, over a read API, or from your agent through a read-only MCP server.
- **Get a suggestion** of at most two skills for a task, or none. This is experimental; see below.
- **Refuse skills that a signer you trust has revoked.** No signer runs yet, so nothing is revoked by default.

## Experimental: `recommend`

`dbg-skills recommend` is experimental. Its suggestions are not production-grade.

- On `held-out-4`, the top suggestion was right for 29 of 60 requests that had a fitting skill (48%). It was wrong for 21.
- On the same set's 30 requests where nothing fits, it gave a suggestion anyway in 2.
- These figures come from the 597-skill snapshot. The published catalog has 579 listed entries: the 18 skills it leaves out lack license evidence. The 48% was not measured again on the 579 listed entries. See [Tuning on the 597-skill snapshot](tuning-597.md).
- Earlier results remain. On `held-out-2` (47 tasks), the top suggestion was right for 18 (38%). On `held-out-3` (60 tasks), it was right for 37 (62%) and answered 1 of 30 tasks where nothing fits. Those sets were used to choose and check earlier rankings. See [Evaluation](evaluation.md).
- The 70% goal is not met. It stays a future milestone.

See [Evaluation](evaluation.md) for the method and the other rankings.

## Known limits

- **DBG does not tell you that a skill is safe.** The static checks find some patterns, and they are easy to avoid. How many bad skills they catch has not been measured.
- **No security scan is complete yet.** None of the 579 catalog skills has a complete security scan. A missing or partial scan is reported as missing. It is never reported as a pass.
- **SkillSpector is optional.** It is a separate program that you install and turn on yourself. It has been tried on Linux only.
- **The catalog holds 579 listed entries, 450 distinct skill contents, 47 packs and 29 sources.** Each entry is pinned to an exact commit.
- **The suggestions are often wrong.** On `held-out-4`, 21 of the 60 top suggestions for requests with a fitting skill were wrong. See the numbers above.
- **The Superpowers recipe is a draft by an AI agent.** No person has confirmed it.
- **Nobody runs a signer yet,** so nothing is revoked by default.
- **The catalog website is live at https://atharv3142m.github.io/developers_became_god/.** There is no hosted MCP server and no npm package. The package is private.
- **Only public repositories on github.com work.**
- **File formats are versioned.** A change to a format needs a new version name.

### Lock limits

A project's lock is `.dbg-skills/apply.lock`. Only delete it when no DBG command is running in that project.

- **macOS and Linux:** if a socket file is removed, delete `.dbg-skills/apply.lock` by hand.
- **macOS:** if a crashed owner's process number is reused by another process, the lock stays until you delete it by hand. DBG refuses rather than take a lock from a live process.
- **Any platform:** if the temporary folder (`TMPDIR`) differs between two DBG processes, the second refuses to proceed. Run every DBG command with the same `TMPDIR`.
- **Socket files from crashed owners** accumulate in the temporary folder. They are safe to delete when no DBG command runs.
- **Windows:** tested in CI and on a Windows PC, including upgrade and rollback. It is not proven on every Windows version.
- **Windows build of the npm `.tgz`:** no text file in the package has Windows line endings. A `.tgz` built on Windows is a different file from the official Linux build, because Windows ignores the file mode. The only difference is that `src/cli.js` is stored as 644 rather than 755. The installed `dbg-skills` command still runs. Use the official `.tgz` and its checksum from `SHA256SUMS`.

## Host evidence

What was tested is recorded in [host testing](host-testing.md). In short:

- **Claude Code 2.1.358:** Linux x64, Windows x64, macOS arm64. Discovery and uninstall.
- **Codex 0.180.0:** Linux x64, Windows x64, macOS arm64. Discovery and uninstall.
- **Codex 0.149.1:** Windows x64. Manual host calls.

Not tested: explicit invocation, implicit activation, resource loading, and whether a skill's output is correct.

## Not tested

- Codex running an installed skill. It does list one.
- Claude Code or Codex running an installed skill on Windows or macOS. The file operations are tested on both.
- Upgrades and rollbacks on macOS.
- Claude Code with the local MCP server, and a tool call by Codex's model.
- The MCP server behind a proxy or on a public address.
- The live scan against GitHub at this commit.
- Any submission to a plugin directory.

## Upgrade from 1.0.0-rc.1

Tested on Linux and on Windows with the 1.0.0 and rc.1 packages. On Windows, an interrupted rc.1 apply was recovered by 1.0.0 safely at each point where the test stopped it. macOS upgrades have not been run.

1. Install the 1.0.0 `.tgz` with the command above.
2. In each project, run `dbg-skills verify`. A lock from rc.1 loads unchanged.
3. Make a new plan with 1.0.0 (`dbg-skills plan <owner/name> --ref <sha> --skill <name> --output plan.json`), then run `dbg-skills apply plan.json`. Applying a new plan updates the lock's scanner version and changes no skill files.
4. A plan made by rc.1 is refused with "The plan has no security field. Make a new one with this version." Nothing is written.

## Roll back to 1.0.0-rc.1

Tested on Linux and on Windows.

1. Run `dbg-skills revert` with 1.0.0 to undo the last change made on this machine.
2. Install the rc.1 `.tgz` globally, as above. In the project, run `dbg-skills verify`, `dbg-skills list` and `dbg-skills restore --offline`. rc.1 reads a lock that 1.0.0 wrote.
3. rc.1 refuses a plan made by 1.0.0 with "The project changed after this plan was made. Nothing was applied. Make a new plan." To continue on rc.1, make a new plan with rc.1.

Not tested: upgrades and rollbacks on macOS, and the plugin zips running a skill in a host.

## License

Apache-2.0. The demo catalog holds short pieces of two MIT-licensed projects, and scan data about this project's own repository, which is Apache-2.0. The notices for the MIT material are in `THIRD_PARTY_NOTICES.md`, also inside the npm package. Skills you install keep their own licenses.

Report a security problem [privately](https://github.com/Atharv3142M/developers_became_god/security/advisories/new).
