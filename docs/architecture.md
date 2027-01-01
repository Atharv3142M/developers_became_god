# developers_became_god

**Registry architecture and implementation plan · 12 December 2026**

Use `developers_became_god` as the GitHub working name and **Developers Became God** as the display name. Use `dbg-skills` as a provisional command name. The package name is provisional.

**Product promise.** Discover skills as they change across the ecosystem, pick an appropriate version for a project, and make that version available to the developer’s existing agent. Users can choose Auto or Manual, see what would be installed, and reproduce the setup on another machine.

**Architecture decision.** Build a public, continuously refreshed discovery index and a local project manager. Track many public sources from the start. Auto draws from a smaller, evidence-backed, versioned pool. Set coverage and freshness targets for published sources. Keep the first release centered on coding workflows and grow coverage without a fixed catalog ceiling.

**Distribution.** Publish a portable skill bundle from the same repository through Claude and Codex marketplace manifests. An eligible ChatGPT workspace can import the GitHub marketplace. The eventual hosted plugin will use a read-only registry MCP adapter. Project installation remains local. See [Distribution](distribution.md) for install commands, release channels and official submission steps.

## What the market already does

| Project | Verified capabilities | What to build or benchmark |
| --- | --- | --- |
| skills.sh and Vercel Skills CLI | Leaderboards from installation telemetry, official listings, search and audit API, packs, well-known sources, individual skill selection, content hashes and frozen restore. Its API documents Vercel OIDC authentication. | Benchmark search and onboarding against it. Use upstream metadata where terms and access permit. Own the GitHub indexing path so a dependency outage or API change leaves our catalog operational. [API](https://www.skills.sh/docs/api) · [CLI commands](https://github.com/vercel-labs/skills/blob/main/docs/commands.md) · [Directory docs](https://www.skills.sh/docs) |
| SkillsMP | Programmatic keyword and semantic search over GitHub skills. | Include it as a discovery comparison. A bigger corpus or semantic search alone is a weak differentiator. [SkillsMP API](https://skillsmp.com/docs/api) |
| GitHub CLI `gh skill` | Native search, preview, installation and skill management tied to GitHub-hosted sources. | Compare the no-account first-run experience and pinning semantics. Give maintainers links back to their native ecosystem. [GitHub CLI manual](https://cli.github.com/manual/gh_skill) |
| Tessl | Package management, registry, versioned evaluation evidence and reviews. | Adopt task-based comparisons. Test whether the whole install → route → verify workflow improves outcomes on a real project. [Registry](https://tessl.io/product/registry) · [Eval guide](https://docs.tessl.io/improving-your-skills/evaluate-skill-quality-using-scenarios) |
| ClawHub | Registry with versions, native search and install for OpenClaw. Its ecosystem has published evidence on scanner disagreement and uneven review coverage. | Use per-version evidence, publisher control and a revocation path as core functionality. Treat scan results as individual observations. [ClawHub docs](https://docs.openclaw.ai/clawhub) · [Ecosystem study](https://arxiv.org/abs/2609.17274) |
| AAS Core and Caliber | AAS offers project-assisted selection, stack validation and plan preview. Caliber scans projects and syncs AI configurations. | Test project recommendations with monorepos and mixed stacks. Show when defaults would conflict with an opinionated installed pack. [AAS Core](https://github.com/sickn33/agentic-awesome-skills#aas-core-agent-first-preview) · [Caliber](https://github.com/caliber-ai-org/ai-setup) |
| @skills, SkillRouter and SkillRet | Existing local or hybrid ways to resolve and select skills. Research reports substantial retrieval misses in large, overlapping catalogs, including misses when only titles and descriptions are used. | Use cheap lexical retrieval first, then test richer indexed evidence and reranking. Measure ranking, activation and outcomes separately. [@skills](https://github.com/SylphAI-Inc/atskills) · [SkillRouter](https://arxiv.org/abs/2603.22455) · [SkillRet](https://arxiv.org/abs/2605.05726) |

The best launch story is a **reproducible project setup with dependency-aware packs**. A user can see the latest upstream change, install a compatible slice or native plugin, share the lockfile, and confirm what happened in chat. Discovery scale gives that workflow depth. Benchmark the full experience before claiming superiority.

## Architecture and ownership

```mermaid
flowchart LR
    S[Known repos and publisher submissions] --> J[Discovery and refresh queue]
    W[Opt-in publisher webhooks] --> J
    J --> C[Commit-pinned extractor]
    C --> P[Catalog and version store]
    C --> E[Review and eval evidence]
    P --> A[Read API and website]
    E --> A
    E --> T[Signed approved snapshot and revocations]
    T --> L[Local project manager]
    P --> T
    A --> M[Manual discovery]
    M --> L
    L --> H[Agent adapter]
    H --> R[Local activation evidence]
```

| Component | First implementation | Contract |
| --- | --- | --- |
| Registry worker | TypeScript worker with a PostgreSQL-backed durable job queue and leased jobs | Observes sources, resolves refs, extracts bounded metadata, versions artifacts and emits changes. Fetched content is inert. |
| Registry API and site | Thin HTTP API, PostgreSQL full-text search and trigram matching, static or server-rendered website | Stable IDs, cursor-paginated search, version history, change feeds and evidence. Site and CLI share the same catalog schema. [PostgreSQL trigram search](https://www.postgresql.org/docs/current/pgtrgm.html) |
| Artifact distribution | Object storage and CDN for approved redistributable bundles and signed snapshots | Digests identify immutable bytes. Cache public read models. Fall back to a last-known snapshot when appropriate. |
| Local CLI and optional bridge | TypeScript CLI, local snapshot cache, per-project config and lockfile. Add a narrow read-only MCP bridge only when a host integration needs it. | Detect workspace, explain options, plan changes, apply approved artifacts, diagnose and roll back. Local ranking uses workspace signals. |
| Agent adapters | Two adapters first, for Claude Code CLI and Codex CLI. Add Cursor, GitHub Copilot, Gemini CLI and OpenCode after testing. | Own discovery paths, explicit or implicit activation, compatibility checks and any observable host trace. Record tested host and OS versions. |
| Evaluation runner | Offline fixture runner, real host smoke tests and a small hosted job for approved evals | Versioned outcomes tied to exact artifact, project fixture, adapter and model. Evaluation uses disposable fixtures and constrained tool access. |

One monorepo with `apps/registry`, `apps/web`, `packages/catalog`, `packages/cli`, `packages/adapters` and `evals/`. One deployment for the API and worker codebase is enough initially, with separate processes. Add a separate search engine or vector service only when the measured search or relevance budget needs it. Keep runtime catalog downloads and host inference independent.

### Discovery and freshness

1. **Seed it deliberately.** Use the [ingestion fixtures](pack-fixtures.md), publisher submissions, vendor-maintained repositories and public GitHub search. Add permissioned directory APIs or publisher feeds as accelerators. Support submitted GitHub URLs first. Add GitLab and publisher-hosted well-known sources after the GitHub path is stable. Private sources can be resolved locally or in an explicitly configured private workspace.
2. **Refresh by signal and observed churn.** Opt-in webhooks for participating publishers, authenticated conditional polling for known public sources, scheduled discovery for new sources, and periodic full reconciliation. Coalesce per repository and channel, prioritize recent publishers and revocation-relevant events, and use queue budgets, Retry-After, jitter and checkpointed cursors. GitHub recommends webhooks and conditional requests. Code search is sampled discovery. It has search limits and indexing gaps, and the tree API flags truncated recursive responses. Walk relevant subtrees or defer with a recorded coverage gap. [REST practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) · [Search API](https://docs.github.com/en/rest/search/search) · [Tree API limits](https://docs.github.com/en/rest/git/trees)
3. **Resolve one commit before reading.** Follow declared stable release and default-branch channels independently. Record upstream version labels as supplied. If a tag moves, retain the old revision, flag the change, and require fresh admission for new bytes. Track repository numeric identity through rename or transfer and display canonical owner and slug. Never advance current pointers from an out-of-order crawl. Re-read the current upstream ref when ordering is uncertain.
4. **Extract with format adapters.** Read standard `SKILL.md` folders, portable Agent Plugin manifests, supported legacy marketplace/plugin manifests and declared `skills/` trees. Inspect nested roots without treating archived fixtures, examples or generated host copies as independent publishers. Resolve duplicate manifests and use bounded fallback discovery for irregular repos. Capture commands, hooks, MCP definitions, external prerequisites and subagent references as metadata. The worker does not invoke upstream setup commands or render untrusted Markdown as live HTML. [Agent Skills](https://agentskills.io/specification) · [Agent Plugins](https://agent-plugins.org/)
5. **Control resource use and publication.** Bound tree entries, archive extraction, reference depth, file counts, compressed and expanded bytes and worker time. Check canonical paths and refuse unsafe entries, unsafe symlinks or arbitrary network destinations. Uncertain licenses allow source links and permitted metadata. They block mirroring or republishing content pending review. Keep a publisher opt-out and takedown path. Dedupe exact bytes for storage and cluster likely forks for display with independent provenance. [GitHub licensing guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)
6. **Expose recency honestly.** Display last successful observation, upstream publication or commit date, last meaningful artifact change, and last evaluated date separately. Track new versions even if zero users install them. A timeout marks the source stale. Confirm deletion or a missing skill before creating a tombstone. Preserve historical records subject to takedown and retention policies.

**Starting targets.** For tracked high-priority sources, aim for 95% of upstream releases indexed within 24 hours. For the long tail, publish a seven-day refresh target and the backlog percentage. Report known sources, successful coverage by format and host, and the size of deferred or failed queues. Report discovery recall against a hand-checked seed set. Do not use a percentage of the worldwide skill ecosystem. Estimate provider demand as polls per hour × changed rate × fetch fan-out plus metadata requests. Tune tiers against real API and queue measurements.

### Identity, metadata and APIs

| Record | Required information |
| --- | --- |
| Source and observation | Provider, durable repository/source ID, aliases, channel, observed commit, last success, declared roots and permission to mirror. |
| Package and module | Package ID, scope, artifact kind, canonical install units, namespaced child IDs, paths, declared host variants. A package can contain multiple skills and native plugin variants. Same names from other publishers get separate IDs. |
| Release and artifact | Human version label if declared, upstream commit, tree or closure digest, immutable bundle digest, included files, file-level license evidence and distribution mode. An unrelated repository commit creates an observation. Identical installable content can reuse the same artifact. |
| Dependency edge | Source and target, edge type, exact version or release scope, host condition, evidence and reviewer status. Types include requires, recommended, conflicts, and replaces. |
| Evidence and policy | Exact artifact digest and closure ID, tested host/model/tool versions, audit tool version, observed checks, admission decision and rationale. Separate publisher verification, license status, scope of scan and support status. |
| Local lock | Registry snapshot ID, resolved source commits, artifact and closure digests, host, mode, exported file ownership and path hashes. Project preferences and user-local state have separate files. |

Suggested endpoints are `GET /v1/search`, `GET /v1/packages/{id}`, `GET /v1/skills/{id}/versions`, `GET /v1/changes?cursor=…`, plus immutable objects and signed snapshots. Paginate results against a catalog generation. Expose a public freshness dashboard and documented API. Keep unauthenticated metadata browsing independent of the install path.

Treat catalog observations and install decisions independently. One version can be **observed**, **indexed**, **reviewed**, and **eligible** for some hosts. It can then be **revoked**. Transfer and rename aliases preserve identity when backed by provider evidence. Copies, imports and forks retain separate provenance. Near-duplicate clustering affects display only.

## Multi-skill repositories

A repository can publish multiple **modules**, a **pack** that composes them, and one or more **native plugins**. The registry treats these as three kinds of install target and lists which are available per version and host.

| Install target | Resolver behavior |
| --- | --- |
| Standalone module | Materialize the complete skill directory and its required resources. Offer standalone install only when the closure is understood and can work under that adapter. |
| Pack or module with dependencies | Present a plan with selected modules, required siblings, optional recommendations, tool requirements and conflicts. Resolve all children from one upstream revision by default. Keep cross-package dependencies explicit and pinned. Block unresolved mandatory edges and dependency cycles. |
| Native plugin | Delegate to the host’s supported plugin install path after showing hooks, commands, MCP servers, agents and required permissions. Prefer a host-supported pinned form. If the host can only follow a marketplace channel, label its version management as host-owned and exclude it from reproducible lock guarantees. |

Classify dependencies using manifests, relative asset references, sibling skill invocations and developer documentation. Automatically verify literal local paths, then let the maintainer or a reviewed pack recipe resolve conditional imports and references expressed in prose. Keep uncertain modules visible and route around them until validated. Preserve relative file layout and native names where the host needs them. A manifest or digest that excludes a necessary shared file cannot be used as a complete install target. Test Windows case-insensitive collisions and path limits.

### Worked example with Superpowers

Superpowers ships a software development workflow with composable skills and harness-specific installation. Its Claude hook configuration declares a `SessionStart` entry, and `using-superpowers` describes how to consult skills and points to separate host references. `systematic-debugging` explicitly invokes the verification skill at completion. Copying a single `SKILL.md` would lose resources and could leave an expected sibling unavailable. [Repo and installation](https://github.com/obra/superpowers#installation) · [Hook config](https://github.com/obra/superpowers/blob/main/hooks/hooks.json) · [Bootstrap skill](https://github.com/obra/superpowers/blob/main/skills/using-superpowers/SKILL.md) · [Debugging skill](https://github.com/obra/superpowers/blob/main/skills/systematic-debugging/SKILL.md)

- **Scan.** Record the repository and one resolved release commit. Index the pack and each skill beneath `skills/`. Record host variants and their respective components. Preserve references, notices and upstream identity. Scanning never runs upstream hooks.
- **Offer full workflow.** On a supported host, show the native Superpowers plugin as a host-managed workflow with its own bootstrap. Reuse an already enabled, compatible install after verification. In this mode, the user can explicitly request a complementary skill. Keep our overlapping process routing out of the way while the owner pack directs the workflow.
- **Offer an independently tested slice.** For `systematic-debugging`, record the observed verification-skill reference and determine whether the skill and all resources can run as a compatible slice. Resolve required siblings from the same commit, preserving the namespace or using an upstream-compatible mapping. Offer the native plugin when its commands or semantics are necessary.
- **Avoid misleading fallbacks.** A subagent-dependent module is eligible only where the required behavior exists or an upstream-supported fallback has passed the same fixture. Show `requires native pack` or `unsupported on this host` when appropriate. A user can still browse the module.
- **Update coherently.** If the verification skill, shared assets or hooks change, recalculate the affected closure and show which prior tests became stale. Review the updated plan and apply the compatible release atomically at the project level. Preserve the previous lock and restorable owned files.

Test Remotion as a simpler collection, Addy Osmani’s Agent Skills as a composable workflow collection, and Impeccable and gstack as executable native integrations. These fixtures prevent a Superpowers-specific solution from being mistaken for a general resolver. [Source and fixture matrix](pack-fixtures.md)

## Local routing, installation and updates

**Auto.** Use the user’s selected package scope, target workspace or monorepo package, local manifest signals, task intent and adapter capabilities. First filter by approved artifacts, user policy, already-enabled workflow owners and required tools. Then score exact matches and lexical evidence. Build optional richer indexed summaries from permitted, inert content. Compare lexical retrieval against body-aware reranking on a held-out set before adding that cost. Keep raw repository files and prompts local by default. Cap our selected context to one primary skill plus a complementary one when justified. In native mode the host owns matching and may activate its existing skills independently.

**Manual.** Browse all visible, policy-allowed entries. A version preview shows the digest, upstream link, license, evidence, components and compatibility. An explicit selection can choose an eligible standalone unit, slice or native pack. When a module is unsuitable, explain the constraint and identify the supported upstream install path. Manual selection uses the same resolver and transaction rules as Auto. Give projects an offline mode, pins, exclusions and an explicit local-only preference.

**First-run target.** Run `dbg-skills init` from the project, choose a detected agent, and select Auto or Manual. Preview what will change and confirm once. Run `dbg-skills doctor` to verify setup. In chat, either ask normally on a verified Auto adapter or request a named skill. The project never relies on one manifest producing identical host behavior. Smoke-test native discovery, explicit invocation, implicit activation and uninstall individually. Use a thin instruction or hook only on hosts where testing shows it helps, with a documented host approval step where required.

**Transaction.** Resolve a read-only plan into exact commits, digests and paths, list capabilities, collisions and affected versions, then lock the project and recheck preconditions before touching disk. Stage and verify bundles. Journal changes so interruption can complete or roll back. Atomically replace individual files where supported, then commit the lock when every mutation succeeds. Skip user-edited managed files and report conflicts. Keep a frozen restore for CI. Native host-managed plugins may have different rollback semantics. [Vercel frozen install behavior](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)

**Refresh and trust.** Refresh metadata automatically. Leave installed artifacts pinned until a reviewed update. Keep online update, rollback and revocation metadata signed and versioned. Before distributing approved third-party bytes, verify an established update mechanism with expiry, key rotation, freshness and rollback protection. An intentional user rollback can select a previously approved version permitted by current policy. It cannot make a revoked digest eligible. On a confirmed revocation, block new activation through our router and show a local disable or uninstall path. A host-native install or already-loaded conversation can persist until the user disables it or restarts the session. Expose offline revocation staleness. [The Update Framework](https://theupdateframework.github.io/specification/latest/)

For first release, allow Auto to use reviewed instruction-only artifacts. Keep plugin hooks, MCP capabilities, executables, and other privileged components outside the default activation pool. Markdown can carry operational instructions. Review the complete dependency closure, visible permissions and semantic behavior. Untrusted text never determines which checks it must pass. Reuse applicable evidence from upstream and state its scope. The public project should expose a reporting and publisher appeal path. [Skills registry scan study](https://arxiv.org/abs/2609.17274)

## Validation and launch sequence

| Stage | Build | Exit evidence |
| --- | --- | --- |
| 1 · Catalog spine | GitHub source ingestion, commit-pinned extractor, catalog schema, diffing and read API. Start with 25–50 seed repositories across formats. Seed from the fixture list and known upstreams. | Fixtures cover standalone skills, nested packs, one plugin with a hook, generated duplicates, a moved tag and a changed reference file. A repeated crawl creates no duplicate artifact. |
| 2 · Install and replay | One pack recipe, two adapters, CLI plan/apply/doctor/revert, project lock, offline cache and user file protection. Add a third adapter after the contract settles. | Demo an approved module or slice in two agents. Test interruption, independent local edits, existing Superpowers installation and a clean frozen restore on Windows plus one Unix OS. |
| 3 · Public registry beta | Search and filters, package/skill/version pages, add-source workflow, change feed, freshness dashboard and report flow. Ship the reviewed Auto pool as a pinned snapshot. | Publish ingestion coverage and actual refresh delays. A first-time user can find a skill, verify scope and complete a real task without a custom account. Sensitive third-party components stay outside default activation. |
| 4 · Quality and scale | Publish cross-host activation tests and retrieval evals, add publisher verification and more sources, measure ranking with and without popularity, add body-aware reranking if it wins. | Show paired task outcomes and cost, run a revocation drill, and publish support tiers and evidence limitations. Grow by freshness and reliability targets. |

First three GitHub issues should cover **source model and commit-pinned scanner**, **Superpowers dependency fixture with one complete slice or a native-only result**, and **CLI plan/apply plus two host smoke tests**. Keep the issue order. The scanner and fixture should establish what an artifact means before client code promises reproducibility.

Measure three stages separately. For discovery, use hand-checked source recall, fresh-release latency and search nDCG/Recall@10 at a fixed catalog snapshot. For routing, include a no-skill class, wrong-stack negatives and sibling collisions. Compare against native discovery and a directory/manual search baseline. For outcomes, compare no skill, manually chosen relevant skill and Auto on identical fixtures. Record loaded permission scope, pass rate, context size, latency and unsupported behaviors. Use host events when available and mark activation unknown otherwise. [SkillRet](https://arxiv.org/abs/2605.05726) · [SkillsBench](https://arxiv.org/abs/2602.12670)

**Launch demonstration.** Start with a clean checkout and show the registry catching an upstream pack change. Install a pinned, appropriate module on a real project. Show why it was selected, prove the host loaded it, and replay the same lock in a second agent. Finish with a regression test passing and a visible undo. Publish the repo, fixture, catalog snapshot and instructions together. That demo is the first credibility milestone. Catalog breadth grows behind it.

## Where the interfaces are documented

- The read API, `/v1/…`, is described in [Local registry](registry.md#read-api) and in the [OpenAPI file](openapi.json).
- The MCP server, which gives the same data to a coding agent, is in [MCP server](mcp.md).
- Every published data format, and which ones can still change, is in [File formats](formats.md).
