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

### Signed-in steps (run once on Windows, see results below)

These steps use Atharv's own sign-ins on the owner's PC. Atharv approved up to 8 short prompts in total, with Claude Code capped at $1 for all of them, and retries counted. This plan sends **5 prompts**: 1 for Claude Code plugin activation (step A) and 4 for the harness (step C, 2 per host). Step B (Codex plugin) is **not run** in this round, for the reason given below. These steps are not evidence until they have been run and the results recorded.

**Spending.** Every Claude Code process has an explicit cap, so the caps add up:

| Run | Prompts | Cap per prompt | Cap total |
| --- | --- | --- | --- |
| A, Claude Code plugin | 1 | 0.25 | 0.25 |
| C, harness, Claude Code | 2 | 0.25 (`--budget-usd 0.25`) | 0.50 |
| Planned total | 3 | | 0.75 |
| Left for retries | | | 0.25 |

A retry of any Claude Code prompt must fit in the $0.25 left, and each prompt is capped alone. A run that reaches its cap is recorded as not tested, with the reason. Codex has no dollar cap, so its prompts are counted only. Step B would add 1 Codex prompt, and it is not run here.

**One shell: PowerShell 7 (`pwsh`), on Atharv's Windows PC.** Every command below is PowerShell. The repository folder is in `$repo`. The check below runs first. It stops before any prompt is sent if a tool is missing or the Codex help text is missing. It does not compare versions with a fixed value, because the PC may run a different version: it records the exact versions, and the note names them.

```powershell
$repo = 'C:\Users\Admin\Documents\GitHub\developers_became_god'
foreach ($tool in 'pwsh', 'node', 'claude', 'codex') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "missing: $tool" }
}
node --version      # record; must be 22.18 or later
claude --version    # record the exact version in the run note
codex --version     # record the exact version in the run note

# The help text below is what the Codex steps depend on. The run stops if any of it is missing.
$codexHelp = codex exec --help | Out-String
foreach ($needle in '--ignore-user-config', 'auth still uses `CODEX_HOME`', '--ephemeral', '--sandbox', '--skip-git-repo-check') {
  if (-not $codexHelp.Contains($needle)) { throw "codex exec --help lacks: $needle" }
}
```

On the Codex version checked here (0.180.0), `codex exec --help` says, for `--ignore-user-config`: "Do not load `$CODEX_HOME/config.toml`; auth still uses `CODEX_HOME`". So skipping `config.toml` does not skip the sign-in, and the sign-in is read from `CODEX_HOME`. Step C depends on that. The same help lists `--trust` as "Save trust for this project and future chats", so the steps must never pass it.

**Preflight, before any step.** Each published ZIP must match its approved hash, or the run stops:

```powershell
Get-FileHash -Algorithm SHA256 "$repo\dist\developers-became-god-claude-1.0.0.zip", "$repo\dist\developers-became-god-openai-1.0.0.zip"
# expected: 9beb516e3be572b56013d42548948c0d72fc733533d75bcb58de33eed541b785  developers-became-god-claude-1.0.0.zip
#           809c642c70f060cd70e2c1d3b8337438fadffea5175e334671f1d03b4a89bd33  developers-became-god-openai-1.0.0.zip
```

Each step unzips the hash-checked file into a new, empty scratch folder under `$env:TEMP` and loads that folder, not the repository copy. Write the exact Claude Code and Codex versions printed by the preflight into the run note, so the evidence names what was tested.

**What the plugin steps can and cannot prove.** The shipped plugin's reference file has no exact text that a model could not guess. Its links are public, and the answer can repeat them from training. So the answer text is never used as proof. A pass depends only on the host's own tool events: the host must start the plugin skill, and its events must show that `references/planning.md` was read.

**Step A, Claude Code plugin, 1 prompt, cap $0.25.** Uses Atharv's Claude Code sign-in. It loads the unzipped plugin for this session only: nothing is installed, and no setting is changed.

```powershell
$scratch = Join-Path $env:TEMP ("dbg-stepA-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $scratch | Out-Null
Expand-Archive -LiteralPath "$repo\dist\developers-became-god-claude-1.0.0.zip" -DestinationPath "$scratch\plugin"
Push-Location $scratch
claude --plugin-dir "$scratch\plugin" `
  -p "/developers-became-god:plan-project-skills Remotion composition work. Plan only. Do not write or install anything." `
  --tools Skill,Read --allowedTools Skill,Read --permission-mode dontAsk `
  --max-budget-usd 0.25 --no-session-persistence `
  --output-format stream-json --verbose | Out-File -Encoding utf8 "$scratch\stepA.jsonl"
Pop-Location
```

`--max-budget-usd 0.25` stops this process when it reaches the cap.

- **Pass:** `stepA.jsonl` has a `Skill` tool use for `developers-became-god:plan-project-skills`, and a `Read` tool use whose `file_path` ends in `skills/plan-project-skills/references/planning.md` with a successful result. The scratch folder has no new files besides `stepA.jsonl`.
- **Fail:** the skill is not started, the reference is not read, a file is written, or the run ends with an error that is not the budget cap.
- **Not tested:** Atharv is not signed in, the cap stops the run, the host fails before the skill starts, or the prompt is refused.

**Cleanup for step A.** Run `Remove-Item -LiteralPath $scratch -Recurse -Force`, after checking that `$scratch` starts with `$env:TEMP`.

**Step B, Codex plugin: not run in this round.** Codex 0.180.0 needs a marketplace to install a plugin, and registering one changes Codex's own `config.toml`. Observed in a sandbox Codex home with no sign-in: a marketplace add created `config.toml` with a `[marketplaces.dbg-test-wrapper]` entry and a plugin cache under `plugins\cache\`. After the plugin and the marketplace were removed, `config.toml` was still there, empty, and the cache and temporary folders were left behind. So the file's hash cannot match its state before the run, and the rule "a different hash after cleanup is a failed step" would fail this step every time. The step runs only if Atharv accepts that Codex changes `config.toml`, and then he decides how that change is judged. Until then, a Codex plugin result is **not tested**.

If it is run, Codex's own writes are: `config.toml`, `plugins\cache\<marketplace>\`, and the temporary folders. `codex exec --ephemeral` avoids session files, and `--sandbox read-only` limits the prompt. A flag that skips the user's config is not used, because it may also hide the plugin; that was not tested.

**Step C, harness, 4 prompts (2 per host).** Uses the `--invoke` commands in [With your account](#with-your-account). The Claude Code run is capped with `--budget-usd 0.25`, which the harness passes to each prompt. The Codex run has no cap. The skill is `dbg-host-check`. Its answer comes from `SKILL.md` (`LANTERN-7C41`) and from `references/lamps.md` (`MARROW-58E2` for lamp 4, `OSPREY-A96F` for lamp 9). These made-up words exist only in the fixture, so they are valid proof. The skill asks for no commands and no file changes. The harness does not check that, so check the host's tool events yourself. Claude Code may use only its `Skill` and `Read` tools, with `dontAsk`. Codex runs in a read-only sandbox, with `--ephemeral` and `--ignore-user-config`.

**Trusted folders.** No step adds one. The Codex probe's arguments are `exec --json --ephemeral --ignore-user-config --skip-git-repo-check --sandbox read-only`, with no `--trust`. For Claude Code, `claude --help` says "The workspace trust dialog is skipped when Claude is run in non-interactive mode (via -p ...)", and steps A and C use `-p`. This comes from the help text and the probe arguments. It was not observed in a run. A trust entry Codex writes would show up as a change to `config.toml`, which the Codex check above counts as a fail.

```powershell
cd $repo
node scripts/host-conformance.ts --host claude-code --invoke --budget-usd 0.25 --output claude-code.json

# Codex state, recorded before and after the Codex call. Only the file hash of config.toml and the names under plugins\cache are read. The credential file is never opened.
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
function Get-CodexState([string]$dir) {
  $cfg = Join-Path $dir 'config.toml'
  $cfgHash = if (Test-Path -LiteralPath $cfg -PathType Leaf) { (Get-FileHash -Algorithm SHA256 -LiteralPath $cfg).Hash } else { 'absent' }
  $cache = Join-Path $dir 'plugins\cache'
  $cacheNames = if (Test-Path -LiteralPath $cache) {
    (Get-ChildItem -LiteralPath $cache -Recurse -Force | Sort-Object FullName | ForEach-Object { $_.FullName.Substring($cache.Length) }) -join "`n"
  } else { 'absent' }
  [pscustomobject]@{ ConfigToml = $cfgHash; PluginsCache = $cacheNames }
}
$before = Get-CodexState $codexHome
node scripts/host-conformance.ts --host codex --invoke --output codex.json
$after = Get-CodexState $codexHome
if ($after.ConfigToml -ne $before.ConfigToml -or $after.PluginsCache -ne $before.PluginsCache) {
  'FAIL: Codex state changed. config.toml before/after: {0} / {1}' -f $before.ConfigToml, $after.ConfigToml
} else { 'Codex state unchanged' }
```

A missing `config.toml` is recorded as `absent`, and so is a missing `plugins\cache`. Absent before and absent after is unchanged. Any other difference, including a file that appears, disappears, or changes hash, is a fail for the Codex call, whatever the answers say.

- **Pass:** each of the four prompt checks passes by the definition in the table above. A command run or file write in the host's events is a fail for this step, even when the answer is right.
- **Fail:** any prompt check fails by its definition, or a command or file write is seen.
- **Not tested:** a check that did not run, with its reason.

Run `--check` on the saved files afterwards. Changing the fixture would change its digest and make the CI evidence stale, so the fixture is left as it is.

## Signed-in runs on Windows, 1 January 2027

These are the first signed-in runs of the plugin steps and the harness. The owner ran them, on their own Windows PC, with their own sign-ins. The round used 6 of the 8 prompts approved for it, and it is closed: no more runs are planned. Raw outputs and evidence files are kept on the PC and are not in the repository, because they include local paths.

**Setup**

- Windows 10.0.26200 x64, Windows PowerShell 5.1. The steps above say PowerShell 7, so this is a deviation. The commands worked in 5.1, but they were not checked in 7.
- Node.js v24.22.1.
- Claude Code 2.1.358. Its model is recorded in the evidence file, not here.
- Codex 0.149.1. The steps above were written for 0.180.0, so this is a deviation. All five help lines the preflight checks were present in 0.149.1.
- Zip hashes matched the approved values before any run.
- Each Claude Code process had a cap of $0.25. Step A cost $0.1476 and $0.1474 in its two runs. The cost of step C was not recorded.

**Results**

| Run | Prompts | Result |
| --- | --- | --- |
| A1, Claude Code plugin, slash command | 1 | **Fail** under the written rule (see below) |
| A2, Claude Code plugin, plain request | 1 | **Pass** under the same written rule (see below) |
| C, harness, Claude Code | 2 | **Pass** on all six checks |
| C, harness, Codex 0.149.1 | 2 | **Fail** on three checks (see below) |
| Codex state check in step C | | **Fail**: the `plugins\cache` listing changed during the run |
| Codex sandbox read check (no model, no prompt) | 0 | **Pass**: a harmless file was read under the read-only profile |
| B, Codex plugin | 0 | Not run |

This is one pass in two runs for step A. It is not a reliable rate.

**Step A1 (slash command).** The prompt began with `/developers-became-god:plan-project-skills`. The written rule required a `Skill` tool event showing that the plugin skill started, and the event stream had none. What it did show:

- The first event (init) lists the plugin `developers-became-god` and the skill `developers-became-god:plan-project-skills`, both among the skills and the slash commands.
- The model made one `Read` of `references/planning.md`, inside the unzipped plugin folder in the scratch folder.
- Two tool calls were denied because the run used `dontAsk` mode, and one `Read` of the scratch folder itself returned an error.
- No file was written except the output file.

The recorded result is a fail under the rule as it was written. The rule was not changed afterwards.

**Step A2 (plain request).** The prompt asked in plain words, without the slash command: to use the `plan-project-skills` skill for Remotion composition work, to plan only, and not to write or install anything. Everything else was the same as A1. The run passed under the same written rule:

- The init event lists the same plugin and skill.
- The model made a `Skill` tool call for `developers-became-god:plan-project-skills`, and the plugin skill started.
- `references/planning.md` inside the plugin was read.
- Other tool calls were denied because of `dontAsk`, and no file was written except the output file.

What differed between A1 and A2 is the prompt: the slash command did not produce a `Skill` event, and the plain request did. Why is not proven. The Claude Code documentation read in this round says that when a skill is invoked, its rendered `SKILL.md` enters the conversation. The page was only partly readable, so this is not verified.

**Step C, Claude Code.** All six checks passed: discovery, explicit invocation, implicit activation, resource loading, output correctness and uninstall. The answers were `LANTERN-7C41 MARROW-58E2 12` and `LANTERN-7C41 OSPREY-A96F 27`. Each prompt was capped at $0.25.

**Step C, Codex 0.149.1.**

- Discovery, explicit invocation and uninstall passed.
- Implicit activation failed. The answer said that "local file access is restricted" and held none of the expected words.
- Resource loading failed. The explicit answer was `LANTERN-7C41 UNKNOWN`. `SKILL.md` was read, but `references/lamps.md` was not.
- Output correctness failed. The answer was the same as the explicit one, so the check failed for the same reason.
- The harness exited with code 3, which means one or more checks failed.

**Codex state check.** The SHA-256 of `config.toml` was the same before and after. The `plugins\cache` listing changed: files named `.codex-remote-plugin-install.json` appeared in the run window. The cause was not found. Under the rule in this section, a change is a fail for the Codex call.

**Codex sandbox read check.** A separate check with `codex sandbox`, using the read-only profile and no model, read a harmless file in a scratch folder and exited with 0. `config.toml` did not change. So on this PC the read-only sandbox, on its own, allowed the read.

**What these results do not show**

- The cause of the three Codex model-run failures is unknown. The read-only sandbox passed a direct read on this PC, which makes it a less likely cause, but it does not rule it out for a model run. The older version 0.149.1 and the skill format are other candidates, and neither was tested. The same fixture passed in Claude Code. The Codex changelog and skill documentation could not be read in this round.
- No Codex run on Windows with 0.180.0, and no Codex run on any other system in this round.
- No plugin skill has been shown to start in Codex. Step B was not run.
- Claude Code 2.1.358 passed on Windows with this one test skill. It says nothing about other skills, other versions or other systems.
- None of these results is a `dbg.host-evidence/v1` record in `host-evidence`. The catalog still shows every host as `untested`.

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
