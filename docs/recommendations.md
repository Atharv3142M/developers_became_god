# Recommendations

```sh
dbg-skills recommend "create a worktree to isolate this feature branch"
```

This suggests at most two skills from your [local catalog](registry.md) for a task in plain words, or none. It works offline, sends nothing anywhere and changes nothing. To install a suggestion, run the `plan` command that it prints, read the plan and apply it.

| Option | Meaning |
| --- | --- |
| `--data <dir>` | The catalog. The default is `.dbg-registry` in the current folder. |
| `--package <dir>` | Look only at this folder of a monorepo |
| `--license <ids>` | Accept only skills whose license evidence names these SPDX ids and has the text |
| `--json` | Prints `dbg.recommendation/v1` |

The exit code is 0 with or without a suggestion. Scripts should read `status`:

| Status | Meaning |
| --- | --- |
| `recommended` | One skill clearly fits. A second one may cover another part of the task. |
| `unsure` | Several skills fit about equally well. They are listed, and none is chosen. |
| `blocked` | Skills match, but none can be used here. The reasons are listed. |
| `no-match` | Nothing in the catalog clearly fits |

## How it decides

1. **Leave out what can't be used here.** Skills that are revoked, rejected by a reviewer, gone upstream, not from a current scan, or that mention other skills nobody has reviewed. Skills with scripts, unless `dbg-skills.json` allows them. Skills with the same name as an installed one. Skills named after a technology that the project doesn't use.
2. **Compare words.** The task is matched with skill names and descriptions. Word endings are ignored, and words about the same topic count too, such as `slow` and `performance`. See [how the rankings work](evaluation.md#how-the-rankings-work).
3. **Answer only when it is clear.** The best skill needs two matching words or one plainly technical one, such as `graphql`. It also needs enough weight, and a score 1.1 times that of the next skill. A skill in another pack with the same folder name does not count as the next one.

`matched` lists the words of the task behind each suggestion, and `rejected` gives the reason for each skill left out in step 1. If a skill that was left out matched better, a note says so.

## What it reads in the project

Manifests such as `package.json`, `pyproject.toml` or `Cargo.toml`, names of folders, `.gitignore`, `dbg-skills.json` and the lock. It reads no source code. It skips hidden folders, dependency and build folders, and what `.gitignore` excludes, with support for `*`, `?`, `**`, `!` and `/` but not for `[...]`. Links are not followed.

If a limit is reached or a manifest can't be read, `complete` is false, and no skill is left out for its technology.

## Limits

- It compares words and does not understand the task. On unseen tasks that a skill fits, it named the right one first in 18 of 47, a wrong one in 5, and stayed silent on the rest. See the [measured results](evaluation.md#result-on-unseen-tasks-2026-12-31).
- The list of topics is in English and covers software work.
- The limits in step 3 were set with one catalog of 42 skills.
- It can't tell whether a skill helps, or whether a host will start it.
- It doesn't see skills that other tools installed.
- There is no automatic mode. Planned, only as an option, and with a preview first.
