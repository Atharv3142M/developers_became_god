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

## Upgrade and roll back

The npm package is not published. Install the `.tgz` file from a GitHub release, with the `SHA256SUMS` file from the same release.

**What was tested:** `scripts/upgrade-check.ts` ran on Windows and macOS in run 53181155214 of the reliability workflow, from `main` at 4e2cd4e, with Node 22.18.0. It had already passed on Linux during development. Each run installed the published 1.0.0-rc.1 and 1.0.0 `.tgz` files and the current build with `npm install --global ./<file>.tgz`, into a throwaway npm prefix and cache. It then ran the linked `dbg-skills` command in one project. After each step it compared every project file, including the lock and the journal. **Not tested:** the macOS stale-lock job in that run, which was still queued when this was written, the signed-in host tests, and any Node version other than 22.18.0 for the upgrade steps.

### Install or upgrade

1. Download `atharv3142m-developers-became-god-<version>.tgz` and `SHA256SUMS` from the release page.
2. Check the file. On macOS or Linux, run `shasum -a 256 -c SHA256SUMS --ignore-missing`. On Windows, run `Get-FileHash` on the `.tgz` and compare the result with its line in `SHA256SUMS`. Do not install a file whose hash differs.
3. Install it: `npm install --global ./atharv3142m-developers-became-god-<version>.tgz`.
4. In each project, run `dbg-skills verify`. A lock written by an older version loads unchanged.
5. Make a new plan with the new version and apply it. A plan made by rc.1 is refused with "The plan has no security field". Make a new plan.

### Roll back

1. With the newer version, run `dbg-skills revert`. It undoes the last change made on this machine. Files you edited are kept.
2. Install the older `.tgz` the same way as above.
3. In the project, run `dbg-skills verify`, `dbg-skills list` and `dbg-skills restore`. The older version reads the lock the newer one wrote.
4. The older version refuses a plan made by the newer one with "The project changed after this plan was made. Nothing was applied." Make a new plan with the older version.

### What was checked between versions

| Lock or plan | Read or applied by rc.1 | Read or applied by 1.0.0 |
| --- | --- | --- |
| Lock written by rc.1 | Yes | Yes, loads unchanged |
| Lock written by 1.0.0 | Yes, after roll back | Yes |
| Plan made by rc.1 | Refused by 1.0.0 | Not applicable |
| Plan made by 1.0.0 | Refused when the project changed | Yes |

The current build and 1.0.0 have the same version number, so the test does not separate them. Its locks and plans are not checked against 1.0.0 as a version change.

### The `--offline` flag

`--offline` on `apply`, `restore` and `revert` means: use only the local cache and never contact GitHub. You do not need it for normal use. The upgrade test uses it, so it never needs the network.

## Stale lock recovery

A project's lock is `.dbg-skills/apply.lock`. Most stale locks clear by themselves. If the owner has died, the next `dbg-skills recover` removes the lock and reports "No change was interrupted".

**Do not delete the lock because of the message alone.** The message "Another process is using this project" can appear while the owner is still running. Version 1.0.0 printed "If none is running, delete ..." after it. Later versions say to wait and point here. Follow the steps below first.

Right after a crash, `recover` can still say "Another process is using this project" for a moment while the dead process finishes. Wait a few seconds, then run the command again. Do not delete the lock for that message.

Use these steps only when a DBG command says "Another process is using this project", and the checks below show that the lock is stale.

**A `.takeover` file.** If the busy message names a file ending in `.takeover`, a process stopped part-way while it replaced a stale lock. That file holds the pid and token of the process that made it. Run the steps above on that file in place of the lock: read its `pid` and `token`, run the process checks, and delete only that file when every check is clear. Then run `dbg-skills recover`.

**Inaccessible command lines.** Windows may not show the command line of some processes. Such a process appears with an empty command line, and that is a stop. Processes started by the npm shortcut are not fully covered by these checks, so do not treat their absence as proof. The same applies to any process you cannot identify.

**Stop rules.** Stop, and do not delete, in any of these cases: the lock cannot be read; its `pid` or `token` is missing; the process found by the `pid` has an empty command line; or a DBG search finds a process with an empty command line. An empty command line is not proof that the process is not DBG.

**The rule.** Remove the lock only when all of these are true: its process number (`pid`) is gone, or belongs to a program that is not DBG; no DBG command is running in this project; and no terminal, editor, agent, MCP server or other tool is using DBG in this project. An empty search result is not proof that no DBG process is running. If any check cannot give a clear answer, or you cannot establish the identity or liveness of the process, stop and keep the lock. A false match only makes you stop, which is safe. For a lock that names another machine, run these checks on that machine. If you cannot reach that machine, stop.

1. **Stop.** Change nothing yet.
2. **Read the lock.** `cat .dbg-skills/apply.lock` (Linux, macOS) or `Get-Content .dbg-skills\apply.lock` (Windows). Note the `host`, `pid` and `token`. If the lock cannot be read, or its `pid` or `token` is missing, stop.
3. **Check the host.** The `host` must be this machine (`hostname`). If it names another machine, run these steps on that machine instead.
4. **Check the process.** A DBG process can run as `dbg-skills`, or as `node .../developers-became-god/src/cli.js`. Both are matched by `dbg-skills|developers-became-god|src/cli\.(js|ts)`. On Windows, the path separator is `\`, so the pattern is `dbg-skills|developers-became-god|src[\\/]cli\.(js|ts)`.
   - Linux, macOS, the process: `ps -ww -p <pid> -o pid=,command=`. Exit status 1 with no output and no error text is the only sign that the process is gone. Any other error, any output that matches the pattern, or a line with only a pid means stop.
   - Linux, macOS, any DBG command: `ps -eww -o pid=,command= | awk 'NF < 2 || /dbg-skills|developers-became-god|src\/cli\.(js|ts)/'`. Any line that belongs to this project, and any line with no command text, means stop. The search can also list the `awk` process that runs it. That is a false match, and it only makes you stop.
   - Windows PowerShell, the process: `Get-CimInstance Win32_Process -Filter "ProcessId=<pid>" | Select-Object ProcessId, CommandLine`. No result means the process is gone. If the query fails or prints an error, stop. A command line that matches the pattern, or an empty command line, means stop.
   - Windows PowerShell, any DBG command: `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -match 'dbg-skills|developers-became-god|src[\\/]cli\.(js|ts)' -or ($_.Name -eq 'node.exe' -and -not $_.CommandLine)) } | Select-Object ProcessId, Name, CommandLine`. Any match that belongs to this project, and any `node.exe` with an empty command line, means stop. Wrapper windows such as `cmd.exe` can also match, and so can other PowerShell windows. The check excludes its own window through `$PID`. A match from a wrapper window is a false match, and it only makes you stop.
5. **If you must stop**, wait for the DBG process to finish, or stop that process yourself. Then go back to step 2.
6. **Right before deleting, read the lock again and run the step 4 search again.** The `pid` and `token` must match step 2. If either changed, or the search now gives any result other than a clear "gone", another process may be using the project: go back to step 2.
7. **Only when steps 2 to 6 each gave a clear answer,** delete `.dbg-skills/apply.lock`. Delete only that file. Leave everything else in `.dbg-skills` alone. If you stopped at any step, do not delete the lock.
8. **Run `dbg-skills recover`.** It finishes an interrupted change if there is one, and it takes the lock itself. Then run `dbg-skills verify` and `dbg-skills doctor`. Both must exit 0. If either reports a problem, stop and report it. Do not edit files by hand.

On Linux and macOS, the lock names a socket, `dbg-lock-<token>.sock`, in the system temp folder. That folder is `os.tmpdir()`, which is the `TMPDIR` variable when it is set. A socket left behind is removed only in step 7, under the same conditions, and only when its name contains this lock's `token`. Windows uses a named pipe, so there is no file to remove.

**What was tested.**
- Linux: a lock whose owner was killed was cleared by `recover` on its own. A lock held by a live owner was refused and left in place.
- Linux: a lock naming another machine was refused by `recover`. The lock was a hand-written file that names another machine. It was not written by a second computer. After the steps above removed it, `recover`, `verify` and `doctor` exited 0 on a real applied project.
- Linux: the `ps` search found an installed DBG command started from the CI-checked 1.0.0 package (`dbg-skills mcp`), and its `src/cli.js` form. An unrelated process was not matched. A line with only a pid triggered the empty-command rule.
- Windows, on a PC, with the CI-built package: a lock owned by a live process that was not DBG was refused by `recover`. After the steps, `recover`, `verify` and `doctor` exited 0. The Windows search command above, used as written, listed a running `mcp` server started directly with `node` (`developers-became-god` and `src\cli.js`), and its `cmd.exe` wrapper, and not its own window. With no DBG process running, it returned no rows. The `node` process that the npm shim starts was not captured. A `node.exe` with an empty command line was not tested.
- Not tested: the process started by the npm shortcut, and a process whose command line Windows cannot show. Treat both as stop conditions, as above.
- macOS: none of these steps was run.

**Busy message, fixed after 1.0.0.** Version 1.0.0 suggested deleting the lock even when its owner was alive. The message now tells the reader to wait and points to these steps. Delete nothing until these steps show the lock is stale. Installations that still run 1.0.0 have the old message until they upgrade.

## What it does not prove

A clean `doctor` means the files are right. It does not mean the host loaded the skill, that the skill is safe, or that it helps. `declaredLicense` is what the publisher wrote in `SKILL.md`, and nobody checked it. `license` summarizes the [license evidence](license-evidence.md) at the locked commit. It is not permission to use or share the skill.

Observed on 29 December 2026, on Linux, with `plan-project-skills` installed by `restore --offline` into a new project:

| Host | File in place | Host listed the skill | Explicit call ran it | Host chose it by itself |
| --- | --- | --- | --- | --- |
| Claude Code 2.1.358 | Yes | Yes, in the session's `init` event | Yes. It read `references/planning.md` and answered with a plan. | Not tested |
| Codex 0.180.0 | Yes | Yes, through `skills/list` in `codex app-server` | Not tested. It needs a signed-in account. | Not tested |

Before the install, the same Claude Code prompt answered that the skill was not installed. Neither host was tried on Windows or macOS with this installer.
