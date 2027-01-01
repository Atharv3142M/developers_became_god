# Security scanning · `dbg.security/v1`

`dbg-skills security` looks for dangerous patterns in one skill and everything it needs, at one commit. It never runs the skill.

```sh
dbg-skills security <owner/name> --ref <ref> --skill <name|path>
dbg-skills security <owner/name> --ref <ref> --skill <name|path> --provider all --output reports.json
```

**No result means that a skill is safe.** Both scanners look for known patterns. They miss new ones, and they also report harmless text, such as a guide that quotes an attack.

| Provider | What it is |
| --- | --- |
| `native` | DBG's own [static checks](skill-passport.md#static-checks). The default. Nothing to install. |
| `skillspector` | [NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector), a separate program that you install. NVIDIA does not endorse DBG. |
| `all` | Both, with one report each. |

## Before you turn SkillSpector on

- **It is not in a sandbox.** It runs with your rights, reads files that a stranger wrote, and could reach your files and network. DBG stops it after five minutes or too much output. DBG does not limit memory or processor use. See [how to limit it](#limit-what-the-scanner-can-do).
- It is 75 Python packages, about 223 MB.
- DBG was tried with it on Linux only.

## Install SkillSpector

DBG supports version 2.14.0 with Python 3.12 to 3.15, and never installs it for you. From a clone of this repository, this checks the hash of every package:

```sh
python3 -m venv skillspector-env
skillspector-env/bin/pip install --require-hashes --only-binary :all: -r test/fixtures/security/skillspector-2.14.0.lock.txt
export DBG_SKILLSPECTOR="$PWD/skillspector-env/bin/skillspector"
dbg-skills security status
```

Without a clone, `pip install --only-binary :all: skillspector==2.14.0` works too, but pip then picks the versions of the other packages. On Windows the folder is `Scripts` instead of `bin`.

`DBG_SKILLSPECTOR` must be a full path. Without it, DBG looks for `skillspector` in `PATH`.

## Limit what the scanner can do

On Linux, a small wrapper cuts off the network and limits memory and processor time. Save it as a file, make it executable and point `DBG_SKILLSPECTOR` at it:

```sh
#!/bin/sh
ulimit -v 4194304  # KiB of memory
ulimit -t 120      # seconds of processor time
exec unshare --user --map-root-user --net -- /full/path/to/skillspector-env/bin/skillspector "$@"
```

Full scans of the five test skills gave the same report ids with and without it. The scanner can still read and change your files. Some systems, such as Ubuntu 24.04 with its default settings, may not let a normal user run `unshare` this way. The scan then ends as `unavailable`.

## What leaves your computer

DBG downloads the skill from GitHub. SkillSpector gets a private copy of those files, which is deleted afterwards. DBG turns off its language model and its online lookup, and passes on none of your environment variables, so no key or token reaches it that way.

## Known vulnerabilities in dependencies

SkillSpector can compare the packages that a skill names with a local copy of the [OSV](https://osv.dev) database. Without one, the report says `not-checked`.

```sh
mkdir -p osv/PyPI osv/npm
curl -fR -o osv/PyPI/all.zip https://osv-vulnerabilities.storage.googleapis.com/PyPI/all.zip
curl -fR -o osv/npm/all.zip https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip
dbg-skills security <owner/name> --ref <ref> --skill <name|path> --provider skillspector --advisories osv
```

The age comes from the date of the file, which `-R` keeps from the server. After 14 days the lookup counts as partial. Download the files again. Only PyPI was tried with the real scanner.

## Read the result

| `state` | Meaning |
| --- | --- |
| `complete` | Every file was analyzed and the output made sense. |
| `partial` | Something was left out. `reasons` and `scope.omitted` say what. |
| `failed` | It ran and gave nothing that can be trusted. |
| `unavailable` | It is not installed, does not work or has another version. |

| `policy.decision` | When | Exit code |
| --- | --- | --- |
| `blocked` | A critical finding, a severity DBG does not know, or a skill that can't be put together | 3 |
| `needs-review` | A high or medium finding, or any state but `complete` | 3 |
| `no-blocking-findings` | Nothing of the above. **This is not an approval.** | 0 |

Exit code 1 is an error and 2 is wrong usage. With `all`, the exit code is 0 only when every report has `no-blocking-findings`.

The scanner's own recommendation is under `upstream`, and DBG does not act on it. Findings that the scanner set aside stay visible under `suppressed`.

Excerpts are short and lose text that looks like a secret. That is a guess, so read a report before you share it.

## Use a report before you install

Save the reports, then name the file when you plan. The plan command reads it and never starts a scanner.

```sh
dbg-skills security <owner/name> --ref <ref> --skill <name> --provider all --output reports.json
dbg-skills plan <owner/name> --ref <ref> --skill <name> --security reports.json --output plan.json
dbg-skills impact plan.json
dbg-skills apply plan.json
```

`dbg-skills doctor --security reports.json` checks what is installed, and `dbg-skills passport` takes the same option.

| What the report says | What happens |
| --- | --- |
| `blocked` | The plan is blocked, and `apply` refuses it. This holds after the report expires. |
| `needs-review` | The plan says so. It can still be applied. |
| `no-blocking-findings` | The plan says so, and that it is not an approval. |
| Partial, failed, expired, missing or for other files | `unknown`. The plan says so. It can still be applied. |

A report counts only for the exact files it was made from, including required skills and shared files. If you plan with a recipe, make the report with the same one. Without `--security`, a plan does not mention reports. A report is not signed, so take it only from someone you trust.

## Accept a finding

A person can accept one finding in one exact version. Pass the file with `--exceptions`:

```json
{
  "schemaVersion": "dbg.security-exceptions/v1",
  "exceptions": [
    {
      "provider": "skillspector",
      "rule": "SC2",
      "closureDigest": "sha256:<64 digits, from subject.closureDigest>",
      "path": "skills/example/SKILL.md",
      "reason": "The command is quoted as a bad example.",
      "reviewedBy": "your name",
      "expires": "2027-03-31"
    }
  ]
}
```

It covers every finding of that rule in that file. It ends when the `expires` day starts in UTC, at most 366 days ahead, or when any file of the skill changes. The finding stays in the report, and an accepted critical finding still needs a review.

## Stored results

A complete SkillSpector result is kept for up to 30 days in `~/.cache/dbg-skills/security`, or in the `security` folder of `DBG_CACHE_DIR`. A change to the files, options or advisory snapshot starts a new scan. The policy and your exceptions are applied again each time.

## Check a new version of the scanner

The normal tests use a fake scanner. `node scripts/security-integration.ts` runs the real one on made-up skills and compares the results with what DBG expects. The **SkillSpector check** workflow does the same on GitHub, once more without a network. Someone has to start it by hand.

Why it works this way is in [decision 5](adr/0005-external-skill-scanner.md).

## Scan the curated catalog

These results were published after 1.0.0 and are not part of that release. The 1.0.0 release notes say it had no SkillSpector results.

`scripts/scan-security-catalog.ts` runs the built-in checks, and SkillSpector when `--skillspector` is given, on every standalone skill of the pinned curated sources. It writes one report per skill and provider to `dist/security-reports/` (not committed). Reports keep upstream excerpts, so they stay out of git. The public catalog only gets the form described in `src/catalog/security.ts`: provider, state, decision, reasons, counts, path and line of each finding, and dates. Excerpts are dropped.

```sh
node scripts/scan-security-catalog.ts
DBG_SKILLSPECTOR=/path/to/skillspector node scripts/scan-security-catalog.ts --skillspector --advisories /path/to/osv
node scripts/scan-security-catalog.ts --public catalog/security.json
node scripts/scan-catalog.ts
```

`catalog/security.json` (schema `dbg.catalog-security/v1`) is the file that is committed and read by the site build. It holds, for each skill digest and closure digest pair, the newest report of each provider in the public form: no excerpts. `scan-catalog.ts` attaches it to the committed `catalog.json`, and `build-catalog.ts --security-public` does the same for a demo or a local registry. The site build in GitHub Actions only reads that file, so it needs no Python and no scanner. A skill whose digests are not in the file shows not scanned.

A stored report is reused only when its closure digest, provider version, provider settings and policy version all match the run. For SkillSpector it also must have used the same advisory snapshot (the digest of its `PyPI/all.zip` and `npm/all.zip` files). Anything else is scanned again.

The run also records the digest of every report in `manifest.json`, in the same folder as the reports, so a report whose bytes changed, or that has no record, is never reused. This guards against accidents and old files, not against someone who can edit that folder.

Sources without a recorded GitHub id are skipped and named in the output, because the scan needs the id that `scripts/check-sources.ts` records.

Scan states the catalog shows:

| State | Meaning |
|---|---|
| not scanned | No report for this skill's digest and closure. Nothing is claimed. |
| incomplete scan | The report is `partial` or `failed`. Some files or checks were not read. |
| completed scan | The report is `complete`. Its decision still applies. |
| needs review | Policy found high or medium findings, or an unknown severity result. |
| blocked | Policy found a critical finding. A later review does not lift it in this catalog. |
| stale evidence | `expiresAt` has passed. Reports expire 30 days after they finish. The page works this out from `expiresAt` at view time. |
| reviewed | A person recorded a review of this digest. The review is shown beside the scan, not in place of it. |

Catalog counts, kept apart on purpose:

- `securityComplete` is the headline. It counts skills with a complete SkillSpector report for the shown digest.
- `builtinComplete` counts skills with a complete built-in (dbg-static) report. It is not SkillSpector coverage.
- `catalog/security.json` `coverage` gives the same numbers per listing and per distinct skill, by provider, and names every listing that is not complete with its state and reason. A listing with no result says why: blocked at the pinned commit, or timed out.

`no-blocking-findings` is not an approval. A skill with no findings is still not guaranteed safe.

## Public file v2 (planned)

**Status:** the scanner still writes `dbg.catalog-security/v1`. This section defines v2, which the scanner will write after the website accepts it. The validator already checks v2 (`src/catalog/security-v2.ts`), and `docs/examples/security-v2.example.json` is a valid example.

### Fields

| Field | Required | Meaning |
|---|---|---|
| `schemaVersion` | yes | `dbg.catalog-security/v2` |
| `generatedAt` | yes | When the file was written (ISO time) |
| `scanner` | yes | The script that wrote the file (`name`, `version`). It is not a provider. |
| `snapshot` | yes | `digest` and `takenAt` of the catalog snapshot the file was made for. `takenAt` may be null. |
| `providers` | yes | One item per provider used: `name`, exact `version`, `rules` (rule set version, or null), `config` (sha256 of its settings), `policy` (policy version). |
| `changes` | yes | What changed since the previous snapshot. See below. |
| `entries` | yes | One item per skill version (digest and closure pair), with its `security` reports. Same fields as v1. |
| `coverage` | yes | Counts by provider and state, **recomputed from `entries`**. The validator rejects a file whose numbers differ. |
| `run` | yes | Facts of the run that made the file. See below. |

Every object refuses fields it does not list. `providers` allows only `dbg-static` and `skillspector`, each once. Versions, rule versions and the change reason have strict patterns or a fixed list, and a length limit.

A v1 file is still accepted, so the website can take both versions while the scanner moves to v2.

### Snapshot digest

`snapshot.digest` is computed from the listings, not from the sources file: the same sources can give a different catalog later, and the site has every listing.

The hashed bytes: one line per listing, `<digest> <closureDigest>` and a newline. Both digests are written exactly as the files hold them, with the `sha256:` prefix. A listing with no closure digest writes `-` in its place. The lines are sorted by code point, and duplicate listings are kept. The text is UTF-8 with no byte order mark. The value is `sha256:` and 64 lowercase hex digits of the SHA-256 of those bytes.

Test values:

- No listings: the bytes are empty, and the value is `sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.
- Four listings, with `a`, `b`, `c` and `d` standing for 64-character hex runs (so `sha256:aaaa…` is `sha256:` and 64 `a`): `(b, c)`, `(a, d)`, `(a, c)` and `(a, -)`. Their sorted bytes are `sha256:aaa… -\n`, `sha256:aaa… sha256:ccc…\n`, `sha256:aaa… sha256:ddd…\n` and `sha256:bbb… sha256:ccc…\n`, and the value is `sha256:6e018ae909da6ab9c7230bde53cda70064b7e94eafa500ca2f969dc84797b86c`.
- The example file has one listing, `sha256:` and 64 `1`s with `sha256:` and 64 `2`s. Its bytes are `sha256:111… sha256:222…` and a newline, and its value is `sha256:b8bac2e02192a7b4bf167606c0ca9ea3db285cc76c7a7edbed539c0902404cfa`.

`snapshot.sourcesDigest` may hold the SHA-256 of `catalog/sources.json` as committed. It is optional and is not used to check the snapshot.

### Changes

Every count in `changes` counts **entries** (digest and closure pairs), not listings or findings.

- `previous` is the previous snapshot's `digest` and `takenAt`, or null when there is none.
- `added`: entries in this snapshot that were not in the previous one.
- `updated`: entries whose skill has a new digest or closure, under the same source path.
- `removed`: entries in the previous snapshot that are gone.
- `newlyFound`: entries that have a complete report now and had none before.
- `expired`: entries whose reports have passed `expiresAt`.

When `previous` is null, `reason` says why (for example "no previous snapshot"), and every count is **null**, not 0, because nothing was compared.

### Run

`run` counts what happened in the run that made the file. They cannot be recomputed from entries, so the validator checks that `scanned + reused + timedOut + blocked + notRun` equals `listings`, that `coverage.entries` and `outOfDate` do not exceed the listings and entries, and that `newFindings` is null exactly when there is no previous snapshot.

| Count | Meaning |
|---|---|
| `listings` | Listings the run was asked to cover |
| `scanned` | Entries the run scanned |
| `reused` | Entries the run reused from earlier reports that still match |
| `timedOut` | Listings stopped by the time limit. No entry is made for them. |
| `blocked` | Listings the scanner could not read at the pinned commit. No entry is made for them. |
| `notRun` | Listings the run did not reach |
| `outOfDate` | Entries whose reports no longer match their skill or closure |
| `newFindings` | Findings that were not in the previous snapshot; null when there is none |

A failed scan is not in `run`. It is an entry whose provider `state` is `failed`, so it is counted in `coverage`. `timedOut` is separate from `failed`, so a time limit is never reported as a failure.

### Example

`docs/examples/security-v2.example.json` has one entry and a run of one listing. Its `snapshot.digest` is all zeros, because the example does not come from a real `catalog/sources.json`.
