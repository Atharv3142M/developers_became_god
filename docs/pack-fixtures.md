# Pack resolver fixtures

Use [Remotion Skills](https://github.com/remotion-dev/skills) for a simple skill collection, [Impeccable](https://github.com/pbakaus/impeccable) for generated host variants and a native hook, [gstack](https://github.com/garrytan/gstack) for native setup, and [DESIGN.md](https://github.com/google-labs-code/design.md) as a project-context format.

## Superpowers resolver fixture

[Superpowers](https://github.com/obra/superpowers) is the first independently researched stress case. Build a **synthetic fixture** for automated tests and a separately pinned integration fixture for checking upstream behavior. This keeps CI stable when upstream changes.

For the live fixture, I resolved release `v7.1.0` to commit `522986dabe61efd8bee711a6ffe30df679cf6195` and checked its complete Git tree. It contains **15 direct skill roots under `skills/`**, Claude and Codex plugin manifests, and separate hook definitions in `hooks/hooks.json` and `hooks/hooks-cursor.json`. The release-tagged debugging skill names the verification sibling. Use these as source-snapshot assertions. The number of installable slices is a separate result that depends on closure and host testing. [Release](https://github.com/obra/superpowers/releases/tag/v7.1.0) · [Pinned tree](https://github.com/obra/superpowers/tree/522986dabe61efd8bee711a6ffe30df679cf6195) · [Pinned debugging skill](https://github.com/obra/superpowers/blob/522986dabe61efd8bee711a6ffe30df679cf6195/skills/systematic-debugging/SKILL.md)

### Synthetic fixture

```text
sample-pack/
  .claude-plugin/plugin.json
  hooks/hooks.json
  skills/
    startup/
      SKILL.md
      references/codex.md
    debug/
      SKILL.md
      references/trace-guide.md
    verify/
      SKILL.md
    delegated-review/
      SKILL.md
```

The test recipe declares a same-release required edge from `debug` to `verify`, a startup-only hook, and a subagents capability requirement on `delegated-review`. The declared edge is test data. It illustrates how to model a reviewed skill relationship without assuming upstream publishers use our schema.

| Test | Expected result |
| --- | --- |
| Scan the repository | Four module records, one pack, one host variant, zero hooks run. |
| Select `debug` as an approved slice | Include `debug`, `verify` and required files. Exclude startup and the hook. Include same-commit resolution and a per-file digest in the plan. |
| Remove `verify` or change it to an unresolved relative target | Index the source and explain why the selected slice cannot be installed. |
| Select the native plugin | Show its hook and the supported installation path. If the host owns the version, show the limits of frozen restore and rollback. |
| Preview `delegated-review` with a host that lacks subagents | Show unavailable for that host unless a separately supported behavior passes the verifier. |
| Change `trace-guide.md` while leaving `debug/SKILL.md` byte-identical | Publish a new slice digest, mark previous evidence as applying to the old digest and keep existing project pins intact. |
| Move a tag or replay an older webhook | Retain old immutable records and resolve current pointers against upstream state. Require fresh evidence for moved-tag content. |
| Detect a compatible enabled workflow pack | Report the installed provider and keep its overlapping processes out of our automatic route. |
| Interrupt apply or alter an owned file before rollback | Recover journaled mutations and preserve the user’s edit. |

### Integration acceptance

Use the pinned revision above. Verify the native install guidance independently for Claude Code and Codex. Record the actual trigger, file and tool capabilities required by the chosen module. For the debugging slice, verify that the final verification step can be reached and completed under the adapter. Store the host release, operating system, artifact digest and fixture output. If the slice fails and upstream requires native setup, publish that compatibility decision and retain the native install path. [Superpowers installation](https://github.com/obra/superpowers#installation) · [Codex tools reference](https://github.com/obra/superpowers/blob/522986dabe61efd8bee711a6ffe30df679cf6195/skills/using-superpowers/references/codex-tools.md)

## Initial contribution workflow

1. A contributor submits the repository or publisher feed URL with an optional skill path. The scanner opens a preview from a specific commit.
2. A maintainer reviews identified install units, dependency edges, ignored copies, licenses and capability requirements. Record the evidence that justified each override. Put parser behavior in fixtures and source-specific knowledge in versioned pack recipes.
3. Catalog the resulting units. Promotion to Auto requires an eligible install plan and a passing host/fixture evaluation for the exact version. When upstream changes material bytes, show the diff and expire the old evidence for that new version.
4. Add one reproducible fixture or held-out query for each new source layout or failure mode. Use a publisher opt-out path for public metadata and a separate invalidation path for published artifacts.

The workflow gives contributors useful GitHub issues from day one. They can add supported sources, fix a pack resolver with a fixture, or confirm a host adapter without maintaining a duplicated skill library.
