# Public catalog snapshot

The snapshot is one JSON file in the `dbg.catalog/v1` format. The catalog website is built from it. It is made from a [local registry](registry.md) and holds metadata only: names, descriptions, paths, hashes, license evidence, dependencies and links to the pinned source. It holds no skill bodies and no quoted lines from upstream files.

## Build it

```sh
node scripts/build-catalog.ts
```

This reads the bundled demo seed, needs no network and writes `dist/catalog.json`.

| Option | Meaning |
| --- | --- |
| `--data <dir>` | Use this registry instead of the demo seed. |
| `--output <file>` | Write here instead. |
| `--security <path>` | Add `dbg.security/v1` reports from a file, or from every `.json` file directly in a folder. Can be repeated. |
| `--as-of <time>` | Judge freshness at this time. The default is now. |

The snapshot is checked in full before it replaces the old file. If anything is wrong, the build fails and the last good file stays.

`node scripts/make-synthetic-catalog.ts 2000` makes a large file of made-up data for tests. Its `data` field says `synthetic`, and a site built from it must say so on every page.

## What the fields mean

`src/catalog/types.ts` describes every field. These are easy to misread:

- **`checkedAt`** is when someone last asked where the tracked branch or tag points. The demo seed records no checks, so its sources have `unknown` freshness.
- **`freshness`** is worked out when the snapshot is built, and it is judged against the newest check in that same snapshot. A catalog that nobody refreshes for months still shows its sources as `fresh` relative to each other. To learn the real age, compare `checkedAt` with the current date. The curated build (`scripts/scan-catalog.ts`) makes that comparison against the clock when it plans a refresh and prints each source as `stale` after 14 days, so a stale source is visible in the job's output. A page should treat a source as stale when `checkedAt` is more than 14 days old today, whatever `freshness` says. A page that is shown later should work it out again from `checkedAt`. A source that was only read in part, or that has a newer commit which was held back, is never `fresh`.
- **`stars`** are repository stars at `checkedAt`. They are not installs.
- **`license: null`** means that nothing was recorded. It does not mean that there is no license.
- **`hosts`** says `untested` until a recorded test covers the exact digest. A plugin manifest is not a test.
- **`security`** lists only reports made for the exact skill digest and closure. No report means that no check was recorded.
- **`at`** in `changes` is always null for now, because the registry records no times.
- **`versionState`** is `current` only for a complete scan of the tracked branch or tag.

There is no "safe" field. A listed skill was read, not approved.

## Which skills are listed

A skill is listed only when its license text is recognized word for word as one of the permissive licenses (MIT, Apache-2.0, BSD, ISC, CC0 and similar), and nothing in its files says otherwise. A skill with no license text, a changed license text, a share-alike or file-level copyleft license, or a plain declaration like "Proprietary" is left out, and the snapshot says why under the skills that depend on it. A skill whose license evidence is `unrecognized` or `multiple` (its declared license and its license texts do not agree) is not listed either, so none is presented as clearly licensed. Those skills are left out with the reason shown. The 18 skills that were listed under this rule before are the Anthropic skills (`docx`, `pdf`, `pptx`, `xlsx` and others) whose SKILL.md says "Complete terms in LICENSE.txt", although the LICENSE.txt files hold the Apache-2.0 text, and `hf-mem`, which declares MIT in SKILL.md while its repository is Apache-2.0. Re-listing them needs a reviewed change that says why the evidence is enough.

## Curated sources

`catalog/sources.json` lists the repositories. Each entry has a pinned commit and a numeric GitHub id. The id, stars and latest pin are read by `scripts/check-sources.ts`, run by the daily **Catalog maintenance** workflow (`.github/workflows/catalog-maintenance.yml`) with the job's token. A repository whose name now belongs to another id is refused.

`scripts/scan-catalog.ts` reads the pins with git (no checkout, no hooks) and writes `catalog.json`, `evidence.json` and `NOTICES.md`. It stops, and does not overwrite anything, when the license files of a source have changed since `evidence.json`, until someone has read them and passes `--accept-licenses`. `--check` writes nothing and fails when the committed files differ from what the pins give.

## Daily maintenance

The **Catalog maintenance** workflow runs every day and on manual dispatch. Its plan job reads the curated sources with `check-sources.ts`, builds the snapshot with `scan-catalog.ts`, and writes `scripts/catalog-maintenance.ts`'s plan. The plan is material when a source was added or withdrawn, when a license needs a reader, when a pin moved and the listing changed, or when the evidence changed. The listing is each skill's and pack's digests, closure digest, license, version state, coverage and security decisions, and the skills and packs themselves. The evidence is each repository's name and id, its license and notice files (path, kind, blob, SPDX) and the skills left out on purpose. Commits are left out of both, so a docs-only commit, or the DBG entry following `main`, does not open a change. Check times and stars alone are not material either. The branch is also pushed when the committed check times are older than half the staleness limit (7 days), so a quiet run still commits in time. A run that moved pins but pushes nothing says so in its job summary, with the repositories and their old and new commits. A material plan that may publish pushes the `chore/catalog-maintenance` branch. The workflow never opens a pull request, merges, or changes a repository setting. While a pull request from the branch is open, the daily run skips the push and says so in its job summary. A person opens the pull request from their own account, which starts the required checks. Events created with `GITHUB_TOKEN` start no new runs, so the branch gets no CI of its own. Nothing merges automatically. A person or the integration thread must confirm every check on the exact head before merging, because GitHub does not block a merge on `main` or `website` when no status check is required. The branch is rebuilt from `main` on every run, so changes added to it by hand are replaced. A license change, or a failed build, never opens a pull request. Its plan says `publish: false` until a person reads the license files and merges a reviewed change.

The security scan is not part of this workflow yet. It is added once the scanner's command-line interface is on `main`.

## Addresses

A skill's `slug` is `owner/repo/skill` in lower case. If two skills in one repository have the same name, both get their folder path instead. If that is also taken, the name gets a part of the hash of the skill's id. A renamed repository gets new slugs, and its numeric `id` stays the same.

## Topics

Topics help people browse. A topic means only that the skill's name or description uses a word from the list in `src/catalog/topics.ts`. It says nothing about quality.

## Leaving something out

`dbg-skills registry withdraw` hides a source. The next snapshot has nothing about it except a change entry with its number. The exporter can also leave out single skills. A skill that needs one of them says so.

## Refreshing the curated sources

`scripts/catalog-refresh.ts` decides, source by source, what one refresh may publish. It reads no network and writes no file, so it is tested offline.

| Decision | When | Effect |
| --- | --- | --- |
| `updated` | the tracked ref moved | the new pin is used |
| `current` | nothing moved and the last check is recent | no change |
| `stale` | never checked, or the last check is older than 14 days by the clock | printed by the build; the snapshot is still built |
| `kept` | `check-sources.ts` failed for this source | the last good snapshot stays for it |
| `license-review` | the license files changed, or the source is new | nothing is published until someone reads them and accepts |
| `withdrawn` | the source has a `withdrawn` record, or it left the list | its skills are left out and it is not read |

Withdrawal is a field on the source in `catalog/sources.json`: `withdrawn: { at, kind, reason }`, where `kind` is `publisher-request` or `source-removed`. `scripts/scan-catalog.ts` skips such a source and leaves out the skills it had before. A publisher who asks to leave the catalog is handled by adding that record in a reviewed change.

Not yet wired: `scripts/scan-catalog.ts` still applies its own license gate and does not print `planRefresh` outcomes. Stale marking is therefore a plan only, not yet a visible flag in `catalog.json`, which has a frozen schema.
