# Release notes for the first release

> **Draft.** Nothing has been released. The version, the commit and the digests are filled in when the owner approves a release.

DBG installs coding-agent skills into a project the way a package manager installs libraries. It pins exact bytes, shows every change before it makes it, puts the same files back on another machine, and undoes a change without touching your edits. It works with Claude Code and Codex.

## What you can do

- **Install, restore, update and undo** skills from public GitHub repositories. [Guide](project.md)
- **See what you are getting:** [license evidence](license-evidence.md), scripts and other abilities, required skills, and [lines worth reading](skill-passport.md).
- **See what an update changes** before you apply it, and check a repository against its lock in CI.
- **Search a catalog on your own machine**, in a page, over a read API or from your agent through a read-only [MCP server](mcp.md).
- **Get a suggestion** of at most two skills for a task, or none when nothing clearly fits. [How well it does](evaluation.md)
- **Refuse skills that a signer you trust has revoked.** [Trust](trust.md)

## Known limits

- **DBG does not tell you that a skill is safe.** The static checks find some patterns and are easy to avoid. How many bad skills they catch has not been measured.
- Codex lists an installed skill. Codex running one has not been tested. Neither host has been tested with an installed skill on Windows or macOS. The file operations are tested there.
- Nobody runs a signer yet, so nothing is revoked by default.
- There is no public catalog and no hosted MCP server.
- The recipe for Superpowers is a draft by an AI agent. No person has confirmed it.
- Only public repositories on github.com work.
- The suggestion benchmark is small, 48 tasks, and written by an AI agent.

## Moving from a preview

Old locks load as they are. [File formats](formats.md#coming-from-an-earlier-preview) has the details, and what will stay the same from 1.0.

## Checksums

`SHA256SUMS` from `npm run release:check` goes here, with the commit it was built from.
