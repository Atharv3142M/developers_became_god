# Implementation milestones

## PR 1 · Commit-pinned GitHub scanner and pack extraction

Build a TypeScript ingestion slice with a deterministic provider interface and injected fixtures. Accept a public repository and ref. Resolve the ref once, then fetch the tree and blobs by exact identifiers. Discover standard skill roots and portable and legacy plugin manifests. Emit versioned JSON for source, observed revision, package, module and distribution capability. Keep a durable repository ID and a separate human alias. With partial or truncated results, return a structured state. Deduplicate repeat crawls. Detect and report a sibling skill reference as an observation with evidence and an unresolved dependency status. Implement one reviewed recipe fixture that closes a required sibling edge. Do not execute source code during extraction.

Acceptance covers a root skill, nested pack, generated duplicate, plugin with a declared hook, unchanged scan, changed reference file, unsafe path, missing sibling, stale event and truncated tree. Use source-controlled synthetic data for CI. With network access, run the pinned Superpowers integration check and record results.

## PR 2 · Read API and change feed

**First slice, done:** a local file-backed registry with immutable observations and versions, idempotent ingestion, evidence-based current pointers, search, version history, a change feed and a catalog page seeded with real sources. See [Local registry](registry.md). Host and dependency filters, paging and version diffs are also done. Still open in this milestone: evidence and license filters, fresh/stale metadata from scheduled refreshes, a rotating source and the public read model.

Persist observations and versioned package artifacts. Add search and filters for host, source, evidence and kind. Publish stable cursor-based history and fresh/stale metadata. Assignment includes one rotating source, a changed skill bundle and a public read model. Validate permitted metadata and attribution before mirroring.

## PR 3 · Project installer and agent adapters

**First slice, done:** saved plans, a lock, offline restore, undo and crash recovery for Claude Code and Codex. See [Install skills in a project](project.md). Still open: an explicit call in Codex, host tests on Windows and macOS, and importing other tools' lock files.

Add CLI plan, apply, doctor and revert. Support one approved standalone artifact and one full dependency group. Provide a lock, a dry-run diff, conflict detection and recovery from interruption. Verify Codex and Claude Code in fresh sessions and record separately whether discovery, explicit invocation and automatic activation occurred. Native upstream plugins remain separate install targets.

## PR 4 · Live marketplace plugin

After the read API is stable, add a hosted read-only Streamable HTTP MCP variant backed by the registry. Begin with `search_skills`, `get_skill_version` and `compare_versions`, returning structured source, pin and compatibility evidence. Keep local filesystem operations in the CLI. Document the data sent to the server and reject arbitrary URL input. Keep the skills-only preview installable.

Before first public OpenAI directory submission, decide whether the public product should include MCP. OpenAI’s submission docs currently say an existing skills-only listing cannot add an MCP server later. Use a separate listing if the releases require different capabilities. [Submission docs](https://developers.openai.com/plugins/deploy/submission)

## Exit evidence

For the first public demo, show a release change detected by the registry, a scoped install plan, one passing outcome from each of two hosts, a frozen restore and an undo. Distinguish observed source evidence, proposed recommendations and confirmed activation.
