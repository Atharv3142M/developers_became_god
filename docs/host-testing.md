# Testing real hosts

DBG puts files in a folder. Whether Claude Code or Codex then finds, runs and follows the skill is a separate question, and only the host can answer it. `scripts/host-conformance.ts` asks.

It makes a temporary project, installs a small synthetic skill with DBG's own planner and installer, and removes it again. The skill holds words that no model can guess. An answer with those words proves which file the host read.

| Check | What proves it |
| --- | --- |
| `discovery` | The host's list has the skill after the install and did not have it before |
| `explicitInvocation` | Called by name, the host answers with a word that only `SKILL.md` has |
| `implicitActivation` | The same for a question that never names the skill. Claude Code must also report that it started the skill. Codex reports no such event. |
| `resourceLoading` | The answers have a word that only the linked file has |
| `outputCorrectness` | The answers are exactly what the skill asks for |
| `uninstall` | A new session no longer lists the skill |

The first and last check need no account. The other four send 2 short prompts and need a signed-in host. A check that did not run says `not-tested`, with the reason. An error from the host is also `not-tested`, not a failure.

## Without an account

You need Node.js 22.18 or later, a checkout of this repository, and the host.

```sh
node scripts/host-conformance.ts --host claude-code
node scripts/host-conformance.ts --host codex
```

The host starts with an empty home folder and few environment variables. That keeps your settings out. It is not a sandbox, and a host may still find a sign-in that is stored elsewhere on the machine. No prompt is sent.

The **Host listing** workflow does the same on Linux, Windows and macOS, on machines without an account.

## With your account

This takes about five minutes for both hosts. **It uses your plan or costs money**: 2 short prompts for each host.

1. Start `claude` once, and `codex` once, and check that you are signed in. Then close them.
2. In the repository folder, run:

   ```sh
   node scripts/host-conformance.ts --host claude-code --invoke --output claude-code.json
   node scripts/host-conformance.ts --host codex --invoke --output codex.json
   ```

3. Look at the printed list. `pass` and `fail` rest on the host's own output. For `not-tested`, the reason says what to do.
4. Read both files before you share them. They hold the system and host versions, the model, token counts and the answers. They leave out your other skills and the host's error messages.

Claude Code may only use its `Skill` and `Read` tools in this test, and stops at 1 US dollar. Codex runs in its read-only sandbox and ignores your `config.toml`. To choose a model, add `--model <name>`.

If the command is not found, pass its path with `--bin`.

## The shipped plugin

The plugin in `plugins/developers-became-god/` has one skill, `plan-project-skills`. It can be checked without an account:

```sh
claude plugin validate plugins/developers-became-god
claude --plugin-dir ./plugins/developers-became-god plugin details developers-became-god
```

On 1 January 2027, in a cloud sandbox with no account, the first command passed and the second listed one skill, `plan-project-skills`, with no hooks, agents or MCP servers. Nothing was run through a host model.

The signed-in steps for the owner's own PC are below. None of them has been run yet, so none of them is evidence.

**Claude Code, plugin activation (1 prompt, owner's Claude Code sign-in):**

1. In an empty scratch folder, start `claude --plugin-dir <repo>/plugins/developers-became-god` and check that `/developers-became-god:plan-project-skills` appears in the skill list.
2. Send one prompt that names the skill and asks for a plan only: `/developers-became-god:plan-project-skills Plan only. Do not write any file.`
3. Record in a note: the host version, whether the skill ran, whether the answer used its reference file, and the first lines of the answer. Keep the note out of `host-evidence`.

**Codex (no plugin loader in this test):** Codex reads the project installer's `.agents/skills` copy, not the Claude plugin. Install the skill with `dbg-skills restore --offline` in a scratch project, then send one prompt with `$plan-project-skills` and the same plan-only wording. That is 1 prompt on the owner's Codex sign-in.

**Harness (4 prompts in total, 2 per host):** the `--invoke` commands in [With your account](#with-your-account). Claude Code uses 2 prompts and has a 1 US dollar cap. Codex uses 2 prompts in its read-only sandbox.

Total: 5 short prompts on the owner's sign-ins, all on the owner's PC. Check the counts against the allowance already given before running anything.

## Is old evidence still good?

```sh
node scripts/host-conformance.ts --check codex.json
```

This starts the host only to read its version. Exit code 3 means that the host version or the test skill has changed, so the evidence no longer applies.

## Recorded so far

Files are in [host-evidence](host-evidence), as `dbg.host-evidence/v1`. The format can still change. They were recorded by the **Host listing** workflow in CI at commit `31dba8a` ([run 52957026658](https://github.com/Atharv3142M/developers_became_god/actions/runs/52957026658)), so each file can be checked against the log that produced it.

| Host | System | Listed | Gone after removal | The four prompt checks |
| --- | --- | --- | --- | --- |
| Claude Code 2.1.358 | Linux x64 (GitHub runner) | Yes | Yes | Not tested |
| Claude Code 2.1.358 | Windows x64 (GitHub runner) | Yes | Yes | Not tested |
| Claude Code 2.1.358 | macOS arm64 (GitHub runner) | Yes | Yes | Not tested |
| Codex 0.180.0 | Linux x64 (GitHub runner) | Yes | Yes | Not tested |
| Codex 0.180.0 | Windows x64 (GitHub runner) | Yes | Yes | Not tested |
| Codex 0.180.0 | macOS arm64 (GitHub runner) | Yes | Yes | Not tested |
| Codex 0.149.1 | Windows x64 (owner's PC, not CI) | Yes | Yes | Not tested by the harness; manual explicit call below |

These are listings with a synthetic skill, not the skill catalog. They say nothing about any published skill, and the catalog still shows every host as `untested` for each skill. The four prompt checks above were not run in CI, so the table says `Not tested` for them.

One earlier manual run did test an explicit call, with a different skill and no `dbg.host-evidence/v1` file. On 29 December 2026, on Linux, Claude Code 2.1.358 ran the `plan-project-skills` skill after [`restore --offline`](project.md) installed it, and read its reference file and answered with a plan. Codex 0.180.0 was listed but its explicit call was not tested, because it needs a signed-in account. Neither host was tested on Windows or macOS with that installer, and the raw output was not saved. Treat that run as a note, not as recorded evidence. See [project.md](project.md#what-it-does-not-prove).

An earlier manual test with another skill is in [project.md](project.md#what-it-does-not-prove).

### Manual explicit calls on Windows, 31 December 2026

These are notes, not `dbg.host-evidence/v1` records. Each host got one prompt that named the skill. The prompt did not test automatic activation, so that check is not tested. The Codex listing above (0.149.1) is in [host-evidence](host-evidence); the Claude Code listing for 2.1.358 is CI's file.

- **Claude Code 2.1.358, Windows:** for the test skill `dart-add-unit-test` (pinned commit `f8b0bb9`, project copy), the host used the project's `.claude` copy through its `Skill` tool and answered from the skill's body. The answer also said the file has no frontmatter description. That is wrong: the file has one. The statement was not checked before it was written.
- **Codex 0.149.1, Windows, model `gpt-5.6-luna`:** the same skill, from the project's `.agents` copy. The description it gave matches the file's frontmatter.
- **Invalid first run:** for `browser-testing-with-devtools`, Claude Code answered from a personal skill of the same name in the user's home folder, not from the project copy. The two files differ. This run is not evidence. It shows that a same-name personal skill can shadow a project-installed one. The coordinator's decision is a warning, not a refusal.
- **Codex default model:** the default model the host came with was not available on the account, so the run needed `--model gpt-5.6-luna`. Earlier Codex notes used 0.180.0; the two versions are not combined here.

Raw outputs are not in the repository. Each run was in a throwaway project, and the words above are what the host printed.

## Limits

- One small skill on one version of a host. It says nothing about other skills, versions or systems.
- One answer to each question. Models vary, so a pass is not a rate.
- The harness itself is tested against a fake host in `test/hosts.test.ts`. That is not evidence about a real one.
