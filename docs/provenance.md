# Where the shipped files come from

Audited on 2026-12-31 for 1.0.0-rc.1, by an AI agent working for the owner. This is a record of what was checked, not legal advice.

## Who wrote the repository

Every commit is by the owner's GitHub account or by Claude, working for the owner. No one else has contributed code. The owner chose Apache-2.0 on 2026-12-29.

## Material from other projects

| What | Where | From | License | How it is handled |
| --- | --- | --- | --- | --- |
| Skill names, descriptions, file names, hashes and single lines | `demo/seed/`, shipped in the npm package | Superpowers v7.0.2 and v7.1.0, Agent Skills 0.6.19 | MIT, read in `LICENSE` at each pinned commit. Neither repository has another license or notice file. | Full license texts in [THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES.md), shipped with the package |
| Skill names in rules and test tasks | `recipes/`, `eval/retrieval/` | The same two repositories | MIT | Same notices. The notes and queries are our own words. |
| Hashes of standard license texts | `src/scanner/license-text.ts` | `spdx-license-list` 6.12.0 | CC0-1.0 | Hashes only. No notice is required. |
| Two standard license texts | `test/fixtures/licenses/`, not shipped | Apache Software Foundation, MIT | Free to copy unchanged | The MIT text names a made-up holder |
| Code of conduct | `CODE_OF_CONDUCT.md`, not shipped | Contributor Covenant 2.1 | CC BY 4.0 | It links to the text, credits the publisher and does not copy it |

## Our own material

- `plugins/developers-became-god/`: the skill, its reference and the manifests. The two plugin archives hold nothing from other projects.
- `assets/icon.png`: a draft made with code by Claude for this project. The owner has not approved it as final branding.
- `test/fixtures/sample-pack/` and every other test repository: made up for the tests.
- There are no fonts, photographs or third-party scripts.

## Dependencies

No runtime dependencies. `typescript` (Apache-2.0), `@types/node` and `undici-types` (both MIT) are used to build and are not shipped. The compiled files contain no TypeScript helper code. CI runs `actions/checkout` and `actions/setup-node`, pinned by commit. Neither is shipped.

## What a check can't settle

On 2026-12-31 the owner stated that DBG is an independent personal project and that, to the best of the owner's knowledge, no employer, university or client has a claim to its original code. That is a statement, not something this audit checked.

Trademarks and the project's name were not searched.

`npm run release:check` and the tests fail if the package loses its license or notices, if the demo data names a repository that the notices don't cover, or if a runtime dependency appears.
