# Security

## Report a vulnerability

Open an [issue](https://github.com/Atharv3142M/developers_became_god/issues/new) that says you have a security report and want a private channel. **Leave the details out of the issue.** Private vulnerability reporting is not enabled on this repository yet.

Only the current `main` branch is supported. There are no releases yet.

## What DBG protects against

The [threat model](docs/threat-model.md) has the full list, with what is left open.

DBG reads repositories that anyone can publish, so it treats every upstream byte as untrusted.

- The scanner accepts `github.com` repositories only. It reads from GitHub's API and raw file host, and does not follow URLs found in content.
- Each file is checked against its Git blob id for the pinned commit.
- Hooks, scripts and MCP servers are recorded as data and never started.
- Symlinks, submodules, path traversal, Windows reserved names and case collisions are refused.
- File count, file size, total size and link depth are limited. A scan that hits a limit is marked partial.

The installer adds these:

- It writes only inside `.claude/skills/` and `.agents/skills/`, plus its own lock, settings and `.dbg-skills/` folder. It refuses linked folders.
- Bytes are checked against the lock before they are written, whether they come from the cache or GitHub.
- Skills revoked by a signer you [chose to trust](docs/trust.md) are refused. DBG does not publish a signed list yet, so by default nothing is revoked.
- Skills with scripts, hooks, pre-approved tools or commands that run on load are blocked unless the project allows them.
- A lock from a cloned repository is treated as untrusted.

`dbg-skills passport` adds [static checks](docs/skill-passport.md#static-checks) that point at lines worth reading. They are easy to avoid for someone who tries.

## What it does not tell you

A successful scan means the bytes match the commit. **It does not mean the skill is safe.** Skill text can instruct an agent to do harmful things. Read a skill before you use it.
