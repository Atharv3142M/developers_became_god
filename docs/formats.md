# File formats and compatibility

Every document that DBG writes names its format in `schemaVersion`, such as `dbg.lock/v1`. This page says which ones you can build on, and what happens when one changes. The rules start with version 1.0. Until then a preview format can still change, with a line in the [changelog](../CHANGELOG.md).

## Stable from 1.0

| Format | What it is | Description |
| --- | --- | --- |
| `dbg.project/v1` | `dbg-skills.json`, your settings | [Schema](schemas/dbg.project.v1.schema.json) |
| `dbg.lock/v1` | `dbg-skills.lock.json` | [Schema](schemas/dbg.lock.v1.schema.json) |
| `dbg.recipe/v1` | A reviewed recipe for a skill pack | [Schema](schemas/dbg.recipe.v1.schema.json) |
| `dbg.scan/v1` | What the scanner found at one commit | [Scanner output](scanner-output.md) |
| Read API, `/v1/…` | The local registry over HTTP | [OpenAPI](openapi.json) |

The schemas check the shape of a document. The commands check more, such as unsafe paths and skills that point at each other, so a document can match its schema and still be refused.

[`examples/find-skill.mjs`](../examples/find-skill.mjs) is a small client for the read API. The [MCP server](mcp.md) offers the same data to an agent. There is no importable library: the npm package has the command only.

## Can still change

`dbg.plan/v1` (1.0.0 added a `security` field, so plans made by 1.0.0-rc.1 must be made again), `dbg.passport/v1`, `dbg.impact/v1`, `dbg.proof/v1`, `dbg.recommendation/v1`, `dbg.license/v1`, `dbg.import/v1`, `dbg.sources/v1`, `dbg.root/v1`, `dbg.snapshot/v1` and the registry's own files. Apply a plan with the version that made it.

`.dbg-skills/`, the cache and the trust file belong to one machine. Don't commit or parse them.

## Other formats

Every `dbg.*` format the code writes is listed here, so that a change to the list is visible. "Internal" means a cache, queue, journal or local store that belongs to one machine or one run. Don't commit it or parse it. The other rows can still change, and none of them is stable. A format is not promoted to stable by being listed.

| Format | Written by | Read by | Status |
| --- | --- | --- | --- |
| `dbg.ancestry/v1` | The registry's ancestry answer (`src/registry`) | The person, or a script that reads the registry's JSON output | Can still change |
| `dbg.catalog/v1` | The catalog build (`scripts/build-catalog.ts`, `src/catalog`) | The catalog website, and the read API | Can still change. See [Public catalog snapshot](catalog.md). |
| `dbg.catalog-sources/v1` | The curated source list (`scripts/catalog-sources.ts`, `scripts/check-sources.ts`) | The catalog refresh (`scripts/catalog-refresh.ts`) | Can still change |
| `dbg.catalog-evidence/v1` | The catalog build (`scripts/catalog-sources.ts`) | The catalog build, which checks licenses before it publishes | Can still change |
| `dbg.catalog-duplicates/v1` | The catalog build (`scripts/catalog-sources.ts`) | Maintainers reading the duplicate report | Can still change |
| `dbg.catalog-security/v2` | The planned public security file (`src/catalog/security-v2.ts`) | The catalog website's security pages, after it accepts v2 | Planned. Described in [Security scanning](security-scanning.md#public-file-v2-planned). |
| `dbg.catalog-security/v1` | The catalog security step (`src/catalog/security.ts`) | The catalog website's security pages | Can still change. A new version is planned, so its fields are not described here. |
| `dbg.catalog-maintenance/v1` | The daily catalog plan (`scripts/catalog-maintenance.ts`) | The catalog maintenance workflow, which decides whether to push the branch | Can still change |
| `dbg.change/v1` | The registry's change feed (`src/registry`) | The read API's `/v1/changes` path | Can still change |
| `dbg.review/v1` | The registry's review records (`src/registry`) | The registry, and the reports built from it | Can still change |
| `dbg.seed/v1` | The demo data (`src/registry`) | `npm run demo` only | Internal |
| `dbg.diff/v1` | The project's change report (`src/project/diff.ts`) | The person, or a script that reads the JSON output | Can still change |
| `dbg.explain/v1` | `dbg-skills explain` (`src/project/explain.ts`) | The person, or a script that reads the JSON output | Can still change |
| `dbg.error/v1` | Error output from each command (`src/cli.ts` and the command modules) | Scripts that run a command and read its error | Can still change |
| `dbg.host-evidence/v1` | The host test (`src/hosts/evidence.ts`, `scripts/host-test.ts`) | The host testing docs and [host-evidence](host-evidence) | Can still change |
| `dbg.intake/v1` | The intake queue (`src/registry/intake.ts`) | `dbg-skills registry intake --status` | Internal |
| `dbg.intake-report/v1` | `dbg-skills registry intake --json` (`src/registry/intake.ts`) | The person, or a script that reads the JSON output | Can still change |
| `dbg.journal/v1` | The project's journal of applied plans (`src/project/types.ts`) | `revert` and `recovery` | Internal |
| `dbg.security/v1` | `dbg-skills security --output` (`src/security`) | The person, or a script that reads the report | Can still change. See [Security scanning](security-scanning.md). |
| `dbg.security-cache/v1` | The security command's cache (`src/security/cache.ts`) | The security command, to reuse an earlier result | Internal |
| `dbg.security-exceptions/v1` | The security policy file (`src/security/policy.ts`) | `dbg-skills security`, which applies it | Can still change |
| `dbg.security-unfinished/v1` | The catalog security scan (`scripts/scan-security-catalog.ts`) | The same scan, to resume | Internal |
| `dbg.security-manifest/v1` | The catalog security scan (`src/security/manifest.ts`) | The same scan, to reuse its saved work and check that nothing was changed by hand | Internal |
| `dbg.catalog-security-changes/v1` | The catalog security scan, with `--skillspector-missing` (`scripts/scan-security-catalog.ts`) | The reviewer of the data change, beside the public file (`security.changes.json`) | Internal |
| `dbg.trust/v1` | The trust store (`src/trust/store.ts`) | `dbg-skills trust` | Internal. The file belongs to one machine. |

## What a change means

- **A field is added, removed or gets another meaning:** the format gets a new number, `v2`. A `v1` document never carries unknown fields.
- **A new release reads the old number** of a stable format until the next major release, and the changelog says so at least one minor release before support ends.
- **Your files are not rewritten behind your back.** A command that only reads leaves an old lock as it is. The next `apply` writes the current format.
- **An older `dbg-skills` refuses a newer lock** with a message. It does not guess.
- **The read API** gets a new path, `/v2/…`, for a change that breaks a client. A new field in a response is not such a change, so ignore fields you don't know.

## Coming from an earlier preview

| Written by | What to do |
| --- | --- |
| A lock from before license evidence was recorded | Nothing. It loads, and the next change fills it in. |
| A registry in the repository folder | It is now made in the folder where you run the command. Pass `--data <old folder>` or move it. |
