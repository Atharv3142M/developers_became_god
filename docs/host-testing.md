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

The release has two plugin ZIPs, built by `npm run package`: `dist/developers-became-god-claude-1.0.0.zip` for Claude Code and `dist/developers-became-god-openai-1.0.0.zip` for Codex. Both hold one skill, `plan-project-skills`.

### Observed without an account

Cloud sandbox, Claude Code 2.1.358 and Codex 0.180.0, no account. Nothing was sent to a model.

- `claude plugin validate plugins/developers-became-god` passed. Its one advice line says the README has no marketplace install line.
- `claude --plugin-dir ./plugins/developers-became-god plugin details developers-became-god` listed one skill, `plan-project-skills`, and no hooks, agents or MCP servers.
- `codex plugin add` cannot use the Codex ZIP alone. Codex answered `marketplace root does not contain a supported manifest`. The ZIP has no `.agents/plugins/marketplace.json`, so Codex needs a marketplace around it.
- With a test-only marketplace around the unzipped Codex ZIP (below), Codex 0.180.0 added the marketplace, installed `developers-became-god@dbg-test-wrapper` (version 1.0.0, enabled), listed it as installed, and removed it. That shows the ZIP's contents install and uninstall. It does not show that the ZIP installs without a marketplace, and it says nothing about a model run.

The test-only marketplace is a folder with the unzipped ZIP in `plugins/developers-became-god/` and this file at `.agents/plugins/marketplace.json`:

```json
{
  "name": "dbg-test-wrapper",
  "plugins": [
    {
      "name": "developers-became-god",
      "source": { "source": "local", "path": "./plugins/developers-became-god" },
      "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
      "category": "Developer Tools"
    }
  ]
}
```

It is a test setup, not part of the shipped ZIP. Use a fresh `CODEX_HOME` outside `/tmp`, because Codex cannot create its command aliases under `/tmp`.

### Signed-in steps (none run yet)

These steps use Atharv's own sign-ins on his PC. Atharv approved them on 1 January 2027, up to 8 short prompts in total, with Claude Code capped at $1. Retries count toward that limit. The plan uses **6 prompts**: 1 for Claude Code plugin activation, 1 for Codex plugin activation, and 2 for each host in the harness. If a step needs a third try, stop and report it. These steps are not evidence until they have been run and the results recorded.

**Preflight, before any step.** Check the published plugin files. Each hash must match the approved value for the 1.0.0 release, and a mismatch stops the run:

```sh
sha256sum dist/developers-became-god-claude-1.0.0.zip dist/developers-became-god-openai-1.0.0.zip
# expected: 9beb516e3be572b56013d42548948c0d72fc733533d75bcb58de33eed541b785  (Claude Code ZIP)
#           809c642c70f060cd70e2c1d3b8337438fadffea5175e334671f1d03b4a89bd33  (Codex ZIP)
```

Each step runs in its own empty scratch folder outside the repository. Keep a note of the host versions.

**What the plugin steps can and cannot prove.** The shipped plugin's reference file has no exact text that a model could not guess. Its links are public, and the answer can repeat them from training. So the answer text is never used as proof. A pass depends only on the host's own tool events. The host must start the plugin skill, and the event stream must show that `references/planning.md` was read.

**Step A, Claude Code plugin, 1 prompt.** Uses Atharv's Claude Code sign-in and loads the published ZIP for this session only. Nothing is installed, and no setting is changed.

```sh
cd <scratch-A>
claude --plugin-dir <repo>/dist/developers-became-god-claude-1.0.0.zip \
  -p "/developers-became-god:plan-project-skills Remotion composition work. Plan only. Do not write or install anything." \
  --tools Skill,Read --allowedTools Skill,Read --permission-mode dontAsk \
  --max-budget-usd 1 --no-session-persistence \
  --output-format stream-json --verbose > stepA.jsonl
```

`--max-budget-usd 1` stops the run when the $1 cap is reached. A run stopped this way is not tested, and must be reported with its reason.

- **Pass:** `stepA.jsonl` has a `Skill` tool use for `developers-became-god:plan-project-skills`, and a `Read` tool use whose `file_path` ends in `skills/plan-project-skills/references/planning.md` with a successful result. The scratch folder has no new files.
- **Fail:** the skill is not started, or the reference is not read, or a file is written, or the run ends with an error that is not the budget cap.
- **Not tested:** Atharv is not signed in, the budget cap stops the run, the host returns an error before the skill starts, or the prompt is refused.

**Step B, Codex plugin, 1 prompt.** Uses Atharv's normal Codex sign-in. A fresh `CODEX_HOME` has no sign-in, so this step does not use one. It uses the default `~/.codex`.

The credential file is never opened, copied or printed. Only the file hash of `config.toml` is taken, and the step checks names and status, not contents.

What the step adds to `~/.codex`:
- a marketplace entry named `dbg-test-wrapper` in `config.toml`;
- the plugin cache under `~/.codex/plugins/cache/dbg-test-wrapper/`.

Before the step, record `codex plugin marketplace list`, `codex plugin list`, and `sha256sum ~/.codex/config.toml`.

```sh
cd <scratch-B>
# the test-only marketplace from the section above, with the unzipped ZIP in plugins/developers-became-god/
codex plugin marketplace add <scratch-B>
codex plugin add developers-became-god@dbg-test-wrapper
codex plugin list                 # must show: installed, enabled
codex exec --json --ephemeral --sandbox read-only \
  "Use the developers-became-god plugin skill plan-project-skills. Remotion composition work. Plan only. Do not write any file." > stepB.jsonl
codex plugin remove developers-became-god@dbg-test-wrapper
codex plugin marketplace remove dbg-test-wrapper
```

Then delete `<scratch-B>` with `rm -rf "${SCRATCH_B:?}"`, check that `codex plugin marketplace list` and `codex plugin list` match the before record, and compare the hash of `config.toml`. If the hash differs, the setup is not back to how it was. Report that, and do not edit the file by hand.

- **Pass:** the install and list succeed. `stepB.jsonl` shows the plugin skill started, and a read event names `references/planning.md`. No write event appears, and the cleanup steps succeed.
- **Fail:** the plugin does not install or list, no read event appears, a write event appears, or a command fails.
- **Not tested:** Atharv is not signed in, the host returns an error, or the prompt is refused.

**Step C, harness, 4 prompts (2 per host).** Uses the `--invoke` commands in [With your account](#with-your-account). The skill is `dbg-host-check`. Its answer comes from `SKILL.md` (`LANTERN-7C41`) and from `references/lamps.md` (`MARROW-58E2` for lamp 4, `OSPREY-A96F` for lamp 9). These made-up words exist only in the fixture, so they are valid proof. The skill asks for no commands and no file changes. The harness does not check that, so check the host's tool events yourself. Claude Code may use only its `Skill` and `Read` tools in this test and stops at $1. Codex runs in a read-only sandbox, with `--ephemeral`.

- **Pass:** each of the four prompt checks passes by the definition in the table above. A command run or file write seen in the host's events is a fail for this step, even when the answer is right.
- **Fail:** any prompt check fails by its definition, or a command or file write is seen.
- **Not tested:** a check that did not run, with its reason.

Run `--check` on the saved files afterwards. Changing the fixture would change its digest and make the CI evidence stale, so the fixture is left as it is.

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
