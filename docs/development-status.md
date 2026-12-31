# Development status

Updated 2026-12-31. Pull request descriptions hold the test output for each change.

## On `main`

- `dbg-skills scan`: commit-pinned scanner, dependency observations, reviewed recipes, slice plans and comparisons (#1).
- The skills-only preview plugin and both marketplace manifests.
- CI on three operating systems, Node-only packaging and contributor docs (#3).
- A local registry and catalog with crash-safe storage and a read API (#4).
- `dbg-skills` project commands: plan, apply, frozen restore, revert and recovery (#5).
- A compiled npm package, not published (#6).
- License evidence for each skill, as `dbg.license/v1` (#7).
- The Apache-2.0 license (#8).
- License evidence in install plans and the lock (#9), and in the registry and its search (#10).
- A draft recipe for the Superpowers v7.1.0 skills (#11). An AI agent wrote it and no person has confirmed it.
- `dbg-skills import`, a read-only preview for skills installed with `npx skills` or `gh skill` (#12).
- Checks that refuse damaged scans, recipes and locks, with fuzz tests (#13).
- One macOS CI job for all Node.js versions (#14).
- `dbg-skills passport` with static checks (#15).
- `dbg-skills trust`: signed approvals and revocations (#16). Nobody runs a signer.
- An offline benchmark for finding the right skill (#17).
- A threat model, safe printing of file names and no redirects to other hosts (#19).
- `dbg-skills recommend` (#20).
- `dbg-skills impact`, `dbg-skills verify` and the verify action (#21).
- `dbg-skills registry intake` and `withdraw`, and a faster search (#22).
- `dbg-skills mcp`, a read-only MCP server for the local catalog (#23).
- HTTP mode for that server, a separate plugin for a hosted catalog, the Pinned D icon and a privacy draft (#24).
- Format rules and schemas, runbooks, an offline lifecycle demo, a release check and draft release notes (#18).
- Notices, a provenance audit and version 1.0.0-rc.1 in every manifest (#25).
- Seven installer fixes, and the shared types for a public catalog and for security reports (#26).
- `dbg-skills explain` (#28).
- Limits, health checks and an orderly stop for the HTTP servers (#27), and a hosting setup tried on one machine (#33).
- `dbg-skills security`, with NVIDIA SkillSpector as an optional scanner (#31).
- A new ranking for `dbg-skills recommend`, chosen on unseen tasks (#32).
- The public catalog file and its strict check (#29).
- A test that installs the npm package and uses every command, on three systems (#30).

Older branches: `claude/project-thread-op2zvf` holds the original registry commit, which #4 keeps in its history. `claude/project-thread-l8c45t` has the same tree as the merge of #1, so nothing in it is missing from `main`.

## Blocked on the owner

- Confirming the Superpowers recipe.
- Deciding whether to run a signer for approvals and revocations.
- Hosting the MCP server in public, which ChatGPT and Claude on the web need.
- Paid host runs, to compare work with and without a skill.
- Publishing to npm. The GitHub pre-release 1.0.0-rc.1 was approved and published. 1.0.0 waits for the owner's approval of the release readiness report.
- Approving the icon and the [privacy text](privacy.md), and supplying terms and a support contact, before any store submission.

## Not verified

- Codex running an installed skill. That needs a signed-in Codex account. Codex does list it.
- Either host on Windows or macOS with a skill installed by `dbg-skills`. CI covers the file operations there.
- `npm run test:live`. It could not reach GitHub's API without hitting the anonymous rate limit. Run the **Live scan** workflow on `main`.
- A tool call by the model in Claude Code or Codex. Both connect to the local MCP server.
- The MCP server on a public address. It was tried behind a TLS proxy on one machine.
- SkillSpector on Windows or macOS.
- Any store submission.

## Next

1. The owner approves the 1.0.0 release readiness report. Then tag and release 1.0.0.
2. The public catalog website is live at https://atharv3142m.github.io/developers_became_god/, built from the branch `website`. After 1.0.0: more curated sources, complete security scans, and more host tests. The suggestions miss the goal of 70% right first. That stays a known limit.
