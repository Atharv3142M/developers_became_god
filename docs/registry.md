# Local registry

The registry turns `dbg.scan/v1` documents from the [scanner](scanner-output.md) into immutable versions and serves them through a small read API and catalog page. It runs locally with Node.js 22.18 or later. It needs no accounts and no network.

## Run the demo

```sh
npm run demo
```

The command ingests the bundled seed into `.dbg-registry/` and starts the catalog at **http://127.0.0.1:4173/**. Running it again ingests nothing new and prints `No new events`. Pass `-- --port 8080` to use another port. Delete `.dbg-registry/` to start over. The folder is created where you run the command, unless you pass `--data`.

1. Open http://127.0.0.1:4173/#q=debugging. Results show skills and packs with their upstream source, pinned ref and commit, dependency status, and whether a skill is an individual skill or part of a pack. Superpowers appears both as a pack and through its `systematic-debugging` skill.
2. Open `systematic-debugging`. It is marked **Needs review** because it mentions `test-driven-development` and `verification-before-completion`, and no reviewed recipe says whether they are required. The page lists the evidence lines, the supporting files, the hooks left to the native plugin, and both observed versions (v7.0.2 and v7.1.0).
3. Search for `plan project` and open `plan-project-skills`. This repository owns that skill, and a review covers its digest. The **Try it in Claude Code** box checks that the checked-out files match the reviewed digest and gives the steps below.

### Load the reviewed skill in Claude Code

From any empty folder, with the repository path filled in:

```sh
mkdir dbg-demo-project; cd dbg-demo-project
claude --plugin-dir "<repo>/plugins/developers-became-god"
```

In the session:

```text
/developers-became-god:plan-project-skills What skills should I use to debug a failing React component test? Give me a plan for this agent.
```

To confirm it loaded:

- Typing `/developers-became-god` lists `developers-became-god:plan-project-skills`.
- When the skill runs, Claude asks to read `references/planning.md` from the plugin folder. That request comes from the skill's instructions. Allow it.
- The answer is an Auto-mode plan with at most two skills, each labeled as a standalone skill, a set with dependencies, or a native plugin.

`--plugin-dir` loads the plugin for that session only and writes nothing to your Claude settings. A plain question without the slash command may be answered by another installed skill, such as an installed Superpowers. Use the command when you need to confirm this skill loaded. The marketplace install in the [README](../README.md#use-the-planning-skill-as-a-plugin) is the persistent alternative.

**Observed on 12 December 2026** with Claude Code 2.1.341 on Windows 11, in an empty folder, using `claude -p --plugin-dir … --output-format stream-json`. The session's `init` event listed the plugin as `developers-became-god@inline` and the skill as `developers-became-god:plan-project-skills`. The slash command ran the skill, which tried to read `references/planning.md`. Non-interactive mode denied that read because the file is outside the session folder; an interactive session asks instead. A plain question in the same setup was answered with the separately installed Superpowers skill.

## Seed data

`demo/seed/manifest.json` lists the ingestion order:

| Step | Source | Why |
| --- | --- | --- |
| 1 | `obra/superpowers` at `v7.0.2` | The initial observation. |
| 2 | `obra/superpowers` at `v7.1.0` with GitHub compare evidence | The changed scan. Eleven skills have new digests, and the releases pointer advances. |
| 3 | `addyosmani/agent-skills` at `0.6.19` | A second composable collection with its own debugging skill. |
| 4 | This repository at `main` (`70a00bf`) | The repo-owned `plan-project-skills` skill with a digest review in `demo/seed/reviews/` and a license report. |

The seed scans hold metadata only: paths, hashes, frontmatter descriptions, short evidence excerpts and links. They copy no skill bodies. Both upstreams are MIT licensed. The seed has no license report for them yet, so the catalog shows their license evidence as not recorded. `npm run seed:refresh` rescans every source over the network and writes a license report for each scan. A review applies to one digest, so re-check `demo/seed/reviews/` after a refresh.

## Storage

```text
.dbg-registry/
  ledger.jsonl                    append-only change events, one line per ingest
  writer.lock                     present only while a process is writing
  objects/observations/<h>.json   write-once scans, named by SHA-256 of their bytes
  objects/ancestry/<h>.json       write-once ancestry evidence
  objects/reviews/<h>.json        write-once digest reviews
  objects/licenses/<h>.json       write-once license reports
```

- An observation is one scan. Its id is `obs:` plus the SHA-256 of the stored scan, with the per-request `selection` and `comparison` fields cleared. The same commit, scanner version and recipe give the same id, so re-ingesting records nothing.
- A version is one `(skill id, digest)` pair. The first observation that shows a new digest emits `version-observed`. Later observations append to that version's history.
- Objects are named by their content and synced to disk before the ledger mentions them. The registry rebuilds its state by replaying the ledger. It checks each object against its name, and each pointer move against the state before it.
- An ingest is one ledger line, so it is recorded completely or not at all.
- One process writes at a time. Readers take no lock and can run alongside it. They see the ledger as it was when they opened it.

### Recovery

| What happened | What to do |
| --- | --- |
| The process or machine stopped during an ingest | Run the ingest again. The unfinished line is ignored and then removed. |
| `Another process is using this registry` | Wait for it to finish. A lock left by a dead process on the same machine is replaced automatically. If the message stays and nothing is running, delete the file it names. |
| `Stored object … does not match its name` or `… is missing` | Restore the directory from a backup, or delete it and ingest your scans again. The registry does not guess at damaged history. |

To back up, copy the directory while nothing is writing. To restore, copy it back. Each open checks every file.

## Channels and the current pointer

A **channel** groups observations whose order matters. Each branch is a channel (`<source>#branch:main`). Every tag of a source shares one `<source>#releases` channel. A commit-pinned scan belongs to no channel and is history only.

### When the current pointer advances

A complete scan moves its channel's current pointer only with one of these pieces of evidence, recorded in the `pointer-advanced` event's `basis`:

| `basis` | Evidence |
| --- | --- |
| `first-complete-observation` | The channel has no current pointer yet. |
| `same-commit` | The scan names the current commit. Example: a rescan with a newer recipe. |
| `ancestry` | A `dbg.ancestry/v1` record from the provider's compare API shows the scan's commit **descends from** the current commit (`status: "ahead"`). The event names the evidence object. |

Otherwise the scan is stored and a `pointer-held` event gives the reason:

| `reason` | When |
| --- | --- |
| `partial-coverage` | The scan is partial or truncated. It cannot replace the current version, and skills missing from it are not removed. |
| `order-unproven` | There is no ancestry evidence for current → candidate. Commit and committer dates are never used as proof. |
| `out-of-order` | Upstream says the candidate is **behind** the current commit. This is a stale or late scan. |
| `diverged` | Upstream says the two commits are on different lines. A maintainer must choose. |
| `tag-moved` | A tag the registry already saw now names another commit. Earlier records stay, and the new bytes need fresh admission. |

Re-ingesting a held scan with new ancestry evidence re-evaluates it. `npm run registry -- ingest scan.json --fetch-ancestry` asks GitHub's compare API (`GET /repos/{owner}/{repo}/compare/{current}...{candidate}`) for that evidence. `npm run registry -- ancestry owner/name --base <sha> --head <sha>` saves it to a file.

A skill is **removed upstream** only when the pointer advances between two complete scans and the newer one lacks it. Its last version stays browsable. Evidence and reviews attach to exact digests. A changed digest starts unreviewed.

## Keep sources up to date

```sh
dbg-skills registry intake demo/sources.json
```

The list says what to follow. DBG looks only at sources you list, and it does not search GitHub for more.

```json
{
  "schemaVersion": "dbg.sources/v1",
  "sources": [
    { "repository": "obra/superpowers", "track": "releases", "priority": "high" },
    { "repository": "owner/name", "track": "branch:main" }
  ]
}
```

`track` is `releases`, for the latest GitHub release, or `branch:<name>`. One run checks every source that is due, one request at a time, scans those that moved and records their license evidence. Then it stops. Run it from cron, Task Scheduler or CI as often as you like.

| Priority | Checked every | Late after |
| --- | --- | --- |
| `high` | 6 hours | 24 hours |
| `normal` (default) | 24 hours | 72 hours |
| `low` | 72 hours | 168 hours |

| What happens | What intake does |
| --- | --- |
| The ref did not move | Nothing is scanned. For branches it sends the last ETag. With a `GITHUB_TOKEN`, GitHub doesn't count such an answer against its rate limit. |
| GitHub's rate limit | Stops and names the time to continue. The source keeps its place. |
| Any other failure | Waits from about 5 minutes, doubling each time. After six failures in a row the source is given up, until you pass `--retry`. |
| The repository is missing or private three times in a row | Marks it as gone and asks once a week. Its history stays in the catalog. |
| The name now belongs to another repository | Gives it up at once and records nothing. |
| A partial scan | Keeps the current version and scans again next time |
| The run is stopped or crashes | The next run continues. Recording the same scan twice changes nothing. |

`--max-requests` (500 by default) stops a run before it starts another source, so one source can go over it. `--status` shows the queue without any request. `--json` prints `dbg.intake-report/v1`. The exit code is 3 if a source failed. The queue is `intake.json` in the registry folder. Deleting it only means that every source is checked again.

To estimate the requests for a day, add 24 divided by the interval for each source. Count two for `releases`. Each source that moved costs about five to ten more. File downloads come from another host and don't count against the API limit.

## Takedowns

If a publisher asks you to drop a source, or you no longer want it:

```sh
dbg-skills registry withdraw <owner/name> --reason "Asked by the publisher"
```

The source disappears from search, details and recommendations, and new scans of it are refused. `--undo` brings it back. The registry never holds skill bodies, but it keeps paths, hashes, descriptions and short excerpts in its files, and the change feed still names the source. To delete those too, delete the registry folder and ingest the other sources again.

## Speed

`node scripts/bench-registry.ts` fills a registry with synthetic scans and measures it. On 2026-12-30, with 100,000 skills from 1,000 sources, Node.js 22.24.0, and a shared cloud machine with 16 GiB of memory and an Intel Xeon at 2.8 GHz:

| Measure | Result |
| --- | --- |
| Record all scans | 6.5 s |
| Open the registry | 1.8 s |
| First search | 367 ms |
| Later searches, 100 runs | 48 ms at the 95th percentile, 186 ms at most |
| Memory | 589 MiB |

The scans are made up, and nothing was measured over a network. This is one run on one machine, not a promise.

## License evidence

The registry keeps [`dbg.license/v1`](license-evidence.md) reports next to the scans of the same commit:

```sh
dbg-skills scan <owner/name> --ref <ref> --output scan.json
dbg-skills license <owner/name> --ref <commit from the scan> --output license.json
dbg-skills registry ingest scan.json
dbg-skills registry license license.json
```

- A report is refused unless a scan of its commit was ingested and has the same skills and digests.
- Evidence counts for one commit. A newer version starts with none, even if the skill's own files are unchanged, because a license file above its folder may have changed.
- Recording the same report again adds nothing. If a commit has several reports, the last one recorded is shown.
- A skill without a report has `license: null`, which means unknown. It never matches a license filter.

## Read API

All routes are `GET` and return JSON. [`openapi.json`](openapi.json) is the machine-readable contract, and a test checks it against the server.

The server has no TLS and no accounts. `dbg-skills registry serve` and the demo listen on a loopback address only and answer only requests addressed to one. With a public name behind a proxy, which only the [hosting setup](hosting.md) uses, it has limits too and shows no local folders. Bad parameters get `400`, and an error body is `{"error":{"code","message"}}`. Successful answers carry an `ETag`; send it back in `If-None-Match` to get `304` when nothing changed.

| Route | Returns |
| --- | --- |
| `/v1/search?q=&kind=skill\|pack&source=&host=&dependency=&license=&licenseStatus=&limit=&cursor=` | Ranked skills and packs, with `source`, `revision` (ref, commit, coverage), `installUnit`, `pack`, `dependency.status` (`standalone`, `needs-siblings`, `needs-review`, `blocked`), `versionState`, `license` and `review`. Matching is lexical over names, descriptions, pack and source names. Common suffixes are stripped, so `debugging` matches `debug`. Every term must match. `host` keeps packages with a native plugin manifest for that host. `dependency` keeps skills with that status. `license` takes an SPDX id and keeps skills whose evidence names that license and no other, with status `consistent` or `declared-only`. `licenseStatus` takes a status, or `not-recorded`. These three filters leave packs out. `generation` is the ledger length the answer was computed at. `nextCursor` works only for that generation; after a change, search again (`409`). |
| `/v1/skills/{id}` | One skill with its slice plan: required siblings, supporting files with hashes, unresolved references with evidence, blockers, excluded hooks and manifests, install targets, license evidence, version history, and `tryIt` for a reviewed repo-owned skill. `{id}` is URL-encoded, for example `github%3A1073224795%3Askills%2Fsystematic-debugging`. |
| `/v1/skills/{id}/versions` | Every observed digest, oldest first, with the observations that saw it, whether it is current, and its review. |
| `/v1/skills/{id}/diff?from=&to=` | Files, dependency mentions, capability hints and executables that differ between two observed digests. File contents are not stored. |
| `/v1/packages/{id}` | A pack's skills with their slice status, manifests, hooks and install targets. |
| `/v1/sources` | Sources, their observations and each channel's current revision. |
| `/v1/changes?cursor=&limit=` | Events after `cursor` (a sequence number, default 0), up to `limit` (default 50, max 500). Pass `nextCursor` back to continue. Sequence numbers are stable because the ledger is append-only. |

Event types are `source-added`, `observation-recorded`, `version-observed`, `ancestry-recorded`, `pointer-advanced`, `pointer-held`, `review-recorded`, `license-recorded`, `source-withdrawn` and `source-readmitted`. An older `dbg-skills` refuses a ledger with an event type it does not know. They are defined in [`src/registry/types.ts`](../src/registry/types.ts).

The catalog page renders upstream text with `textContent` only and is served with a strict Content Security Policy. Upstream Markdown is never turned into HTML.

## Out of scope here

Crawling, Auto activation and a hosted MCP server are later milestones. The [local MCP server](mcp.md) reads this registry. See [Implementation milestones](implementation.md).

## Tests

`ingest` refuses a scan with a missing or malformed field that the catalog reads (`src/registry/scan-shape.ts`). The same check runs when stored scans are read back.

`test/fuzz.test.ts` changes one to three random places in a scan, a recipe, a lock and a plan, and expects each result to be accepted or refused with a planned error. It also runs the text parsers on 200 KB of repeated punctuation. The cases are the same on every run. Set `DBG_FUZZ_SEED` and `DBG_FUZZ_RUNS` to try others.

```sh
npm test            # includes test/registry.test.ts
npm run test:registry
npm run typecheck
```

`test/registry.test.ts` uses a deterministic fixture history on `main` (A → B → C, a truncated D, and a diverged X). It covers ingest → search → version history → change feed, idempotent re-ingestion with no rewritten files, partial scans that cannot remove skills or move the pointer, late and diverged scans that cannot overwrite the current version, a moved tag, a removed skill, the bundled seed, and the HTTP routes. It also covers interrupted appends, damaged files, competing writers, paging, version diffs, bad requests and license evidence.
