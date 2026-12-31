# Security

## Report a vulnerability

[Report it privately on GitHub](https://github.com/Atharv3142M/developers_became_god/security/advisories/new). Only the maintainer can read the report. **Don't open a public issue for it.**

Fixes go to `main` and the newest release. 1.0.0-rc.1 is a preview: a fix may come only in the next version.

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

`dbg-skills security` can start one outside program, SkillSpector, and only if you install it and ask for it. Nothing else in the installed package starts a program. It is [not in a sandbox](docs/security-scanning.md#before-you-turn-skillspector-on).

## What it does not tell you

A successful scan means the bytes match the commit. **It does not mean the skill is safe.** Skill text can instruct an agent to do harmful things. Read a skill before you use it.
