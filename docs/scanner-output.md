# Scanner output · `dbg.scan/v1`

`dbg-skills scan` resolves one public GitHub repository and an explicit ref to a single commit, reads that commit's tree, and prints a deterministic JSON document. The TypeScript types in [`src/scanner/types.ts`](../src/scanner/types.ts) are the source of truth for this contract. A breaking change gets a new `schemaVersion`.

```sh
npm run scan -- obra/superpowers --ref v7.1.0
npm run scan -- fixture/sample-pack --ref main --recipe recipe.json --select debug --previous old.json --output scan.json
```

The ref is required. It can be a branch, a tag, `refs/heads/…`, `refs/tags/…` or a full 40-character commit SHA. A name that is both a branch and a tag is refused as ambiguous. Set `GITHUB_TOKEN` to raise the API rate limit. Errors go to stderr as `{"schemaVersion":"dbg.error/v1","error":{"code","message"}}` with exit code 1; usage errors exit with 2. Error messages never include tokens or provider response bodies.

## How a scan reads a repository

1. Validate the repository (`owner/name` or a `https://github.com/owner/name` URL only) and the ref.
2. Read repository metadata. Private repositories are refused.
3. Resolve the ref once, following annotated tags, to a commit and its tree.
4. Read the recursive tree for that tree id. Every later read uses that commit.
5. Read only skill folders, linked shared files, plugin and marketplace manifests and hook files. Each blob is fetched by commit and checked against its Git blob id before use.

Upstream content is data. The scanner never runs hooks, scripts or setup commands, never renders Markdown, and never follows symlinks or submodules. A test checks that the scanner sources contain no process spawning or code evaluation.

## Top-level fields

| Field | Meaning |
| --- | --- |
| `schemaVersion`, `scanner` | `dbg.scan/v1` and the scanner name and version. |
| `source` | `id` (`github:<numeric repository id>`), durable `repositoryId`, human `alias` at observation time, `url`, `defaultBranch`. Identity uses the numeric id, so a rename keeps the same IDs. |
| `revision` | `requestedRef`, `refKind` (`branch`, `tag`, `commit`), `qualifiedRef`, resolved `commit` and `tree`, `committedAt`. |
| `coverage` | `state` is `complete` or `partial`. `truncated` mirrors the provider's tree flag. `gaps` lists every limit or truncation that left something unread. Limits are reported with the result. |
| `recipe` | The reviewed recipe that was applied, or `null`. |
| `packages` | Install groups. `kind` is `pack` or `standalone-skill`, with `modules`, `manifests` and `hooks`. |
| `modules` | One record per skill folder. See below. |
| `manifests` | Plugin and marketplace manifests: path, `format` (for example `claude-plugin`, `codex-plugin`, `agent-plugin`, `claude-marketplace`), `host`, `name`, `version`, declared components and marketplace entries with resolved local paths. |
| `hooks` | Hook files and inline hook blocks with their events and command strings as data. `executed` is always `false`. `scope` comes from a recipe. |
| `dependencies` | Module edges. See below. |
| `ignoredCopies` | Generated host copies, examples, fixtures, vendored or build output, with `duplicateOf` when they match an indexed module. |
| `distribution` | Install targets per package: a `module` target owned by the registry lock and one `native-plugin` target per host manifest, owned by the host, listing the hooks, MCP servers, commands and agents it would bring. `mcpFiles` names the root `mcp.json` or legacy `.mcp.json` files, which are read as data. No server is started. |
| `diagnostics` | Unsafe entries, unreadable manifests, recipe mismatches and naming notes. |
| `selection` | A read-only slice plan when `--select` is given. |
| `comparison` | The comparison with `--previous`. |

Arrays are sorted by stable keys and the output carries no wall-clock time, so the same commit, inputs and scanner version produce byte-identical JSON.

## Modules

A module is a folder with a `SKILL.md`. `discovery` says how it was found: `skills-directory` (`<pack>/skills/<name>/`), `root-skill` (repository root), `host-directory` (for example `.claude/skills/` when no canonical copy exists) or `fallback` (any other folder within the depth limit). A `SKILL.md` below another module belongs to that module.

| Field | Meaning |
| --- | --- |
| `id` | `<source id>:<path>`, for example `github:1073224795:skills/systematic-debugging`. |
| `name` | Folder name. A different frontmatter `name` is reported as a diagnostic. |
| `files` | Every file in the folder with `blobSha`, `sha256`, `size` and `executable`. |
| `digest` | `sha256:` over the sorted lines for the module's own files and for every shared file in its closure. It changes when any file in that closure changes, including a reference or a template reached through a shared guide. |
| `sharedFiles` | Files outside any module reached by local Markdown links from the module, followed transitively (a skill links to a guide, which links to a template; both join the closure). Depth is limited by `maxLinkDepth`. |
| `closureGaps` | Links that could not be verified: the depth limit was hit, a shared file could not be read, or the tree is partial. A non-empty list makes a slice `needs-review`. |
| `references` | Links and backticked paths with a status: `internal`, `shared-file`, `sibling-module`, `missing`, `unknown` (partial tree) or `outside-repository`. Links inside fenced code blocks are ignored. Backticked paths are observations only. |
| `capabilityHints` | Text evidence such as a mention of subagents. Hints are not requirements. |
| `capabilities` | Requirements declared by a reviewed recipe. |
| `executables` | Script files in the folder. They are recorded, never run. |
| `issues`, `status` | `blocked` when an issue prevents installing the module as-is: an unsafe entry, an unread or mismatched file, or a dangling link. |

## Dependencies

| `basis` | `status` | Meaning |
| --- | --- | --- |
| `observed` | `unresolved` | The scanner saw a sibling mention (`namespace:name`, a backticked name, a hyphenated name, a link into another module, or a link from a shared file that points into another module, with that shared file's path and line as evidence). A link counts as a sibling dependency only when its target exists at this commit. A link to a missing target blocks a complete scan with `dangling-reference`, and records a closure gap (`needs-review`) on a partial tree. It is evidence, not a decision. A plan that leaves such an edge out stays `needs-review`. `targetFound` is `false` for a namespaced name that has no module and `null` when the tree was partial. |
| `recipe` | `resolved` | A reviewed recipe declares the edge and the target exists at the same commit. |
| `recipe` | `broken` | A reviewed recipe declares the edge and the target is absent at this commit. |

A recipe (`dbg.recipe/v1`) names its source by `repositoryId` or `alias`, and its edges by module path or unique name. Each rule is resolved to module identity before any rule is applied. If one rule says A `requires` B and another says A `conflicts` with B (in either order, and whichever names are used), the scan fails with `invalid-input`. The error names both modules and both rules. It is ignored with a diagnostic when it describes another repository.

`reviewedDigests` is optional and maps each module path to the digest that was read for the review. If a module has another digest at the scanned commit, the scan reports `recipe-outdated` and the rules from that module settle nothing: its mentions stay unresolved, and each `requires` rule becomes an unresolved edge. `conflicts` rules still count. Without the field, a recipe applies to every version, so new recipes should have it. See [`test/fixtures/recipes/sample-pack.recipe.json`](../test/fixtures/recipes/sample-pack.recipe.json).

## Selection plans

`--select debug` plans the closure of the named modules from the scanned commit. It follows `requires` edges from a recipe, includes linked shared files and lists each file with its blob id and SHA-256. `closureDigest` covers all included files.

| `status` | When |
| --- | --- |
| `complete` | Every edge is reviewed and every file was read and verified. |
| `needs-review` | An observed edge is unresolved, a shared-file link could not be verified, or coverage is partial. `unresolved` lists the reasons. |
| `blocked` | A required sibling is missing, a link dangles, an entry is unsafe, a file failed verification, the required graph contains a cycle (`dependency-cycle`, naming every skill in it), or two skills in the required closure conflict (`conflict`). The required closure is resolved completely before conflicts are checked. |

Plans never include plugin hooks. Hooks, other modules in the pack and native manifests appear under `excluded` with the reason. Use the `native-plugin` distribution target for hook behavior.

## Comparisons

`--previous` takes an earlier scan of the same source. Old records are never rewritten. Pointers are compared only within the same branch or tag (`qualifiedRef`). Commit timestamps are not treated as proof of order.

| `pointer` | Meaning |
| --- | --- |
| `unchanged` | Same ref, same commit. No new artifacts. |
| `uncertain-order` | Same branch, new commit. The scanner cannot prove ancestry, so `advancePointer` is `false`. Confirm the order with the upstream compare API first. |
| `tag-moved` | The same tag now names another commit. `requiresFreshAdmission` is `true`. The previous digests stay in `retainedArtifacts`. `advancePointer` is `true` only when both scans are complete. |
| `different-ref` | The two scans name different branches or tags. Modules are not compared and `advancePointer` is `false`. |
| `commit-pinned` | One side is a commit request. A commit does not move a pointer. |
| `different-source` | The previous scan describes another repository. Nothing was compared. |

`advancePointer` is `false` whenever either scan is partial.

Module changes use these values:

| `change` | Meaning |
| --- | --- |
| `added`, `removed`, `changed`, `unchanged` | Complete evidence on both sides. |
| `unknown` | A module missing from a partial listing (on either side), or a missing digest. It is not reported as removed. |

Evidence attached to an earlier digest applies only to that digest.

## Safety limits

Defaults: 50,000 tree entries, 2,000 files read, 1 MiB per file, 32 MiB in total, 400-character paths, fallback discovery 8 folders deep. Paths that are absolute, contain `..`, backslashes, control or Windows-reserved characters or names, a `.git` segment, or collide on a case-insensitive filesystem are reported and never read. A module that contains one is `blocked`.

## Verification

```sh
npm test            # marketplace preview tests and offline scanner tests
npm run test:scanner
npm run typecheck   # needs the dev dependencies from npm install
npm run test:live   # network: pinned obra/superpowers v7.1.0 check
```

The live check asserts that `v7.1.0` still resolves to `522986dabe61efd8bee711a6ffe30df679cf6195`, that the tree has 15 direct skill roots under `skills/`, Claude and Codex plugin manifests and both hook files, and that the debugging skill's reference to `verification-before-completion` is reported as unresolved without a reviewed recipe. A successful scan is separate from a successful host install, which is PR 3.
