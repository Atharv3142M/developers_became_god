# Install skills in a project

`dbg-skills` installs reviewed skills into one project, pins them to exact bytes, and can put them back or undo them. It supports Claude Code and Codex. It is a preview: formats can still change before 1.0.

## Set up

There is no published package yet. From a clone of this repository, `npm install --global .` puts `dbg-skills` on your path. You can also run `node <clone>/src/cli.ts` in its place. You need Node.js 22.18 or later.

## Try it

Run these in a project folder:

```sh
dbg-skills init
dbg-skills plan Atharv3142M/developers_became_god --ref main --skill plan-project-skills --output plan.json
dbg-skills apply plan.json
```

Then start a new session and call the skill: `/plan-project-skills` in Claude Code, or `$plan-project-skills` in Codex.

Commit `dbg-skills.json` and `dbg-skills.lock.json`. On another machine, `dbg-skills restore` writes the same bytes. `dbg-skills revert` undoes your last change.

## Commands

| Command | What it does | Writes to the project |
| --- | --- | --- |
| `init [--host claude-code,codex]` | Creates `dbg-skills.json`. Without `--host` it looks for files such as `CLAUDE.md` or `AGENTS.md`, and falls back to both hosts. | Yes |
| `plan <owner/name> --ref <ref> --skill <names> [--recipe <file>]` | Shows what an install would change and why it might be blocked. Skills already installed from that repository move to the same commit. | No |
| `plan --update <owner/name> [--ref <ref>]` | The same for the skills already installed from a repository. | No |
| `plan --remove <names>` | Plans a removal, including dependencies nothing else needs. | No |
| `plan --sync` | Follows a changed host list and puts back missing files. | No |
| `impact <plan file> [--offline]` | Shows what a saved plan changes about each skill. See [Before you update](#before-you-update). | No |
| `apply <plan file>` | Applies exactly that plan. It refuses if the project changed since. | Yes |
| `restore [--offline]` | Writes missing files from the lock. It never changes the lock, so it suits CI. | Yes |
| `revert [--dry-run]` | Undoes the last change made on this machine. Run it again to bring the change back. | Yes |
| `recover` | Cleans up after an interrupted change. `apply`, `restore` and `revert` also do this first. | Yes |
| `list` | Installed skills and whether their files match the lock. | No |
| `check` | Asks GitHub whether locked branches or tags moved. | No |
| `doctor [--security <file>]` | Looks for missing, edited or linked files and same-named personal skills. | No |
| `verify` | Compares the project with its lock, offline. See [Check a repository in CI](#check-a-repository-in-ci). | No |
| `recommend <task>` | Suggests at most two skills from the local catalog. See [Recommendations](recommendations.md). | No |
| `import` | Lists skills that other installers put here and suggests plans that would replace them. | No |

Every command takes `--project <dir>` and `--json`. `--output` saves a plan so that `apply` can use it. `plan` and `doctor` take `--security` with [saved security reports](security-scanning.md#use-a-report-before-you-install).

| Exit code | Meaning |
| --- | --- |
| 0 | Done, or nothing to do |
| 1 | Failed. Nothing was applied, or the change was rolled back. |
| 2 | Wrong usage |
| 3 | A blocked plan, edited files, moved refs, or problems found |

## Before you update

```sh
dbg-skills plan --update <owner/name> --output plan.json
dbg-skills impact plan.json
```

`impact` compares the installed version of each skill with the planned one: files, scripts and other abilities, required skills, license evidence, new [static findings](skill-passport.md), and approvals or recipe reviews that covered only the old version. It ends in one of four recommendations:

| Recommendation | Meaning |
| --- | --- |
| `blocked` | The plan can't be applied. The exit code is 3. |
| `look-closely` | Something other than plain text changed. The reasons are listed. |
| `read-changes` | Only text changed. Read it, because text is what an agent follows. |
| `nothing-to-do` | Nothing changes |

`--json` prints `dbg.impact/v1`. The findings catch some patterns only. A report without reasons does not show that an update is safe.

## Check a repository in CI

`dbg-skills verify` checks that the settings and the lock are valid, that every installed file matches the lock, that skill folders hold nothing else, and that no skill has a script or another ability that `dbg-skills.json` doesn't allow. It reads the installed bytes again and does not rely on the lock's own list. It uses no network, writes nothing, and exits with 3 when something is wrong.

`--json` prints `dbg.proof/v1`. The same files always give the same document. It names the lock's hash, the pinned commits and the state of each check. A check that could not run says `not-checked`. That is normal for `revocations` in CI, where no signer is trusted.

This repository has a GitHub action that runs it. It needs Node.js 22.18 or newer, read access to the code and no token:

```yaml
permissions:
  contents: read
steps:
  - uses: actions/checkout@<full commit SHA>
  - uses: actions/setup-node@<full commit SHA>
    with:
      node-version: 24
  - uses: Atharv3142M/developers_became_god/actions/verify@<full commit SHA>
```

There is no release yet, so pin a commit that you have looked at. `verify` finds drift from the lock. Someone who can change the lock and the files together passes it, so review lock changes like code.

## Move from another installer

`dbg-skills import` looks at the skills already in `.claude/skills` and `.agents/skills`. It is a preview: it changes nothing and uses no network.

| Installed with | Where the source is recorded | What the preview knows |
| --- | --- | --- |
| [`npx skills`](https://www.npmjs.com/package/skills) | `skills-lock.json` | Repository, path, and the commit or ref. For version 2 of that file, also whether you edited the skill. |
| [`gh skill install`](https://cli.github.com/manual/gh_skill_install) | `metadata` in the installed `SKILL.md` | Repository, path and ref. Local edits are shown as unknown, because the command rewrites `SKILL.md`. |

To switch:

1. Run `dbg-skills import` and note the suggested `plan` commands.
2. Save any local changes you want to keep, then remove the old folders. A plan never replaces a folder that `dbg-skills` did not install.
3. Run `dbg-skills init` if the project has no `dbg-skills.json`. Then run each `plan` command with `--output`, review it and apply it.
4. Delete what is left of `skills-lock.json`.

Skills from GitLab, other Git hosts, npm packages, downloads and local folders are listed without a plan. So are skills with no recorded source, and those at the top level of a repository.

## What blocks a plan

- **An unreviewed dependency.** The skill mentions a sibling, and no [recipe](scanner-output.md#dependencies) says whether it is required. Pass one with `--recipe`. The lock keeps it for later updates. The repository has one for [Superpowers](#superpowers-recipe).
- **A missing or conflicting dependency, or a cycle.**
- **More than instructions.** The skill carries a script, pre-approved tools, hooks, a command that runs on load, or settings this version does not recognize. Read the files it names. If you accept skills like that in this project, set `"allowPrivileged": true` in `dbg-skills.json`.
- **A plugin in disguise, or files outside the skills folder.** Claude Code loads a skill folder that contains `.claude-plugin/` as a plugin. Hidden files, embedded manifests and shared files that would land outside the skills folder are refused. Use the publisher's native plugin.
- **A revoked skill.** A signer you trust revoked it. See [Signed approvals and revocations](trust.md). This also stops `apply`, `restore` and `revert`.
- **A moved tag.** The tag you locked now names another commit. Review it, then plan with the full commit SHA.
- **Your own files.** An edited file that would be replaced, a folder that is already there, or a linked folder on the path.

Plugin hooks and MCP servers are never installed. The plan names the ones it leaves out.

## Superpowers recipe

[`recipes/superpowers-7.1.0.recipe.json`](../recipes/superpowers-7.1.0.recipe.json) lets you install a Superpowers skill with only the siblings it needs:

```sh
dbg-skills plan obra/superpowers --ref v7.1.0 --skill systematic-debugging --recipe recipes/superpowers-7.1.0.recipe.json
```

| Skill | Installed with |
| --- | --- |
| `systematic-debugging` | `test-driven-development`, `verification-before-completion` |
| `test-driven-development`, `requesting-code-review`, `dispatching-parallel-agents` | nothing else |
| `writing-skills` | `test-driven-development` |
| `subagent-driven-development` | `finishing-a-development-branch`, `requesting-code-review`, `using-git-worktrees` |
| `executing-plans` | those four, `systematic-debugging` and its two siblings |
| `writing-plans` | `executing-plans` and everything it needs |
| `brainstorming` | `writing-plans` and everything it needs |

A sibling is **required** when the skill tells the agent to use it as a step, or runs one of its files. It is only **recommended** when it is an alternative, background or an example. Recommended skills are not installed.

- **An AI agent wrote this recipe after reading the full text of the skills. No person has confirmed it.** The plan says so. Read it before you rely on it.
- It covers v7.1.0 only. If an update changes a skill, that skill needs a new review.
- `writing-plans` offers two ways to run a plan. A recipe can't say "one of these", so both are installed.
- `using-superpowers` is left out. It introduces the whole pack and is loaded by the plugin's startup hook, so use the native plugin for it.
- Several of these skills contain scripts, so the plan is blocked until you read them and set `allowPrivileged`.

## Your edits

`dbg-skills` never replaces or deletes a file you edited. An update that needs to replace one is blocked. A removal or revert leaves it in place and lists it under **Kept**, so the host can still load an edited `SKILL.md` until you delete it.

Git can change line endings on Windows, which `doctor` reports. To prevent that, add this to `.gitattributes`:

```text
.claude/skills/** -text
.agents/skills/** -text
```

## Files

| File | Purpose | Commit it? |
| --- | --- | --- |
| `dbg-skills.json` | Your settings: `hosts` and `allowPrivileged`. | Yes |
| `dbg-skills.lock.json` | `dbg.lock/v1`: repository ids, commits, dependency edges, the recipe used, and the size and hash of every file. | Yes |
| `.claude/skills/`, `.agents/skills/` | The installed skills. | Optional. `restore` can recreate them. Check the publisher's license before you share them. |
| `.dbg-skills/` | The journal and the bytes `revert` needs. It ignores itself in Git. | No |

Downloaded files are cached in `~/.cache/dbg-skills`, or in `DBG_CACHE_DIR` if you set it. `restore --offline` uses only that cache.

## If something goes wrong

A change first saves every file it needs, then writes a journal, then replaces files one at a time, and writes the lock last. If the process dies before the lock is written, `dbg-skills recover` puts the old files back. If it dies after, recovery finishes the change. Files you touched in between are left alone.

Behind a proxy, set `NODE_USE_ENV_PROXY=1` so that Node.js uses `HTTPS_PROXY` (Node.js 22.21 or later). If GitHub's rate limit stops you, set `GITHUB_TOKEN`.

## What it does not prove

A clean `doctor` means the files are right. It does not mean the host loaded the skill, that the skill is safe, or that it helps. `declaredLicense` is what the publisher wrote in `SKILL.md`, and nobody checked it. `license` summarizes the [license evidence](license-evidence.md) at the locked commit. It is not permission to use or share the skill.

Observed on 29 December 2026, on Linux, with `plan-project-skills` installed by `restore --offline` into a new project:

| Host | File in place | Host listed the skill | Explicit call ran it | Host chose it by itself |
| --- | --- | --- | --- | --- |
| Claude Code 2.1.358 | Yes | Yes, in the session's `init` event | Yes. It read `references/planning.md` and answered with a plan. | Not tested |
| Codex 0.180.0 | Yes | Yes, through `skills/list` in `codex app-server` | Not tested. It needs a signed-in account. | Not tested |

Before the install, the same Claude Code prompt answered that the skill was not installed. Neither host was tried on Windows or macOS with this installer.
