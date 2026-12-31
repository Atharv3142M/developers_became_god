# Release notes for 1.0.0-rc.1

This is a preview of the first release, for people who want to try it and report problems. It is on GitHub only: not on npm and not in a plugin directory.

DBG installs coding-agent skills into a project the way a package manager installs libraries. It pins exact bytes, shows every change before it makes it, puts the same files back on another machine, and undoes a change without touching your edits. It works with files for Claude Code and Codex.

## Try it

You need Node.js 22.18 or later.

1. Download the `.tgz` file and `SHA256SUMS` from this release, and compare the checksum.
2. Run `npm install --global ./atharv3142m-developers-became-god-1.0.0-rc.1.tgz`. There are no other packages to download.
3. In a project, run `dbg-skills init` and follow the [guide](https://github.com/Atharv3142M/developers_became_god/blob/v1.0.0-rc.1/docs/project.md).

The two `.zip` files are the skills-only plugin for Claude and for OpenAI hosts.

## What you can do

- **Install, restore, update and undo** skills from public GitHub repositories.
- **See what you are getting:** license evidence, scripts and other abilities, required skills, and lines worth reading.
- **See what an update changes** before you apply it, and check a repository against its lock in CI.
- **Search a catalog on your own machine**, in a page, over a read API or from your agent through a read-only MCP server.
- **Get a suggestion** of at most two skills for a task, or none when nothing clearly fits.
- **Refuse skills that a signer you trust has revoked.**

## Known limits

- **DBG does not tell you that a skill is safe.** The static checks find some patterns and are easy to avoid. How many bad skills they catch has not been measured.
- The bundled catalog holds 42 skills from three repositories, at fixed versions.
- Suggestions are often silent or missing. On held-out-2 (47 tasks), the top suggestion was right for 18 (38%). On held-out-3 (60 tasks), it was right for 37 (62%) and answered 1 of 30 tasks where nothing fits. The 70% goal is not met. See [Evaluation](evaluation.md).
- The recipe for Superpowers is a draft by an AI agent. No person has confirmed it.
- Nobody runs a signer yet, so nothing is revoked by default.
- There is no public catalog and no hosted MCP server.
- Only public repositories on github.com work.
- File formats can still change before 1.0.0.

## Not tested

- Codex running an installed skill. It does list one.
- Claude Code or Codex with an installed skill on Windows or macOS. The file operations are tested on both.
- Claude Code with the local MCP server, and a tool call by Codex's model.
- The MCP server behind a proxy or on a public address.
- The live scan against GitHub at this commit.
- Any submission to a plugin directory.

## Moving from a preview

Old locks load as they are. [File formats](https://github.com/Atharv3142M/developers_became_god/blob/v1.0.0-rc.1/docs/formats.md#coming-from-an-earlier-preview) has the details.

## License

Apache-2.0. The demo catalog holds short pieces of two MIT-licensed projects. Their notices are in `THIRD_PARTY_NOTICES.md`, also inside the npm package.

Report a security problem [privately](https://github.com/Atharv3142M/developers_became_god/security/advisories/new).
