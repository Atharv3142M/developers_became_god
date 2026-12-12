# Prompt for Claude Code

Open a checkout of `Atharv3142M/developers_became_god` and paste the prompt below.

---

You are implementing the first registry milestone for **Developers Became God**. Work in the current Git checkout. Start by reading these files in order:

1. `README.md` for current status and product intent.
2. `docs/architecture.md` for data ownership, discovery, security and product boundaries.
3. `docs/distribution.md` for Claude, Codex and ChatGPT packaging contracts.
4. `docs/pack-fixtures.md` for synthetic cases and the pinned Superpowers revision.
5. `docs/implementation.md` for milestone scope and acceptance.

Implement PR 1 from the milestone document. First confirm what already exists and run `npm test`. Then implement a minimal TypeScript registry ingestion command, a GitHub provider boundary, a versioned documented JSON output and synthetic tests. Keep the normal CLI entry point usable with a repository and explicit ref. Use sanitized errors, bounded reads, deterministic output and an injectable provider. Resolve a ref to a commit before inspecting files. Record inferred dependencies as unresolved until evidence or a reviewed recipe establishes them. For the synthetic debugging fixture, resolve a known required sibling from the same commit and test its asset closure. Respect existing manifests and the name `developers_became_god`.

Run acceptance checks for the cases in PR 1. Verify `obra/superpowers` at the pinned revision if network access is available. Its public tree has 15 direct skill roots under `skills/`. A successful scan and a successful host install are separate results. For any integration you cannot run, report the exact blocker and evidence still required.

Keep hosted deployments, MCP, public marketplace submission, broad crawling and automatic activation outside this PR. Preserve the existing skill-only preview. Work on a branch if the current checkout is on the default branch. Present the working changes, commands and test results. Push or open a PR when the maintainer authorizes it.

---
