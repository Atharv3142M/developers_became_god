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

`dbg.plan/v1` (from 1.0.0-rc.1 to the next release it gained a `security` field, so plans made before it must be made again), `dbg.passport/v1`, `dbg.impact/v1`, `dbg.proof/v1`, `dbg.recommendation/v1`, `dbg.license/v1`, `dbg.import/v1`, `dbg.sources/v1`, `dbg.root/v1`, `dbg.snapshot/v1` and the registry's own files. Apply a plan with the version that made it.

`.dbg-skills/`, the cache and the trust file belong to one machine. Don't commit or parse them.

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
