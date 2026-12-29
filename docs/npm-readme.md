# dbg-skills

Installs coding-agent skills into a project for Claude Code and Codex, pinned to exact bytes. You can restore the same files on another machine and undo a change. This is a preview: formats can still change before 1.0. It needs Node.js 22.18 or later.

```sh
dbg-skills init
dbg-skills plan <owner/name> --ref <branch|tag|sha> --skill <name> --output plan.json
dbg-skills apply plan.json
```

`plan` shows every file and writes nothing to the project. `apply` does what the plan says, or refuses if the project changed since. Commit `dbg-skills.json` and `dbg-skills.lock.json`.

- `dbg-skills restore` writes the locked files again.
- `dbg-skills revert` undoes your last change.
- `dbg-skills doctor` checks the installed files. It does not prove that a skill is safe or useful.
- `dbg-skills --help` lists every command.

Set `GITHUB_TOKEN` if you reach GitHub's rate limit.

Licensed under Apache-2.0. Skills you install keep their own licenses.

[Full guide](https://github.com/Atharv3142M/developers_became_god/blob/main/docs/project.md) · [Source and issues](https://github.com/Atharv3142M/developers_became_god)
