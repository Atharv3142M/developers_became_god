# Developers Became God

A planned public registry and local project manager for coding-agent skills. The registry will track upstream changes. The project manager will resolve compatible skills and packs into pinned installs.

**Starter status.** This repo ships a skills-only preview called **Plan Project Skills**, plus GitHub-hosted marketplace manifests for Claude and Codex. The preview recommends a short skill list or helps compare an individual skill with a full plugin. The live registry, automated router and installer are implementation milestones.

## Install the preview

Claude Code, from a session:

```text
/plugin marketplace add Atharv3142M/developers_became_god
/plugin install developers-became-god@developers-became-god
/developers-became-god:plan-project-skills
```

Codex, from a terminal:

```sh
codex plugin marketplace add Atharv3142M/developers_became_god
codex plugin add developers-became-god@developers-became-god
codex plugin list
```

In a new session ask: “What skills should I use to debug a failing React component test? Give me a plan for this agent.”

For Claude's Plugins UI and an eligible ChatGPT workspace, use the repository URL:

```text
https://github.com/Atharv3142M/developers_became_god
```

The UI steps, permissions, official directory submission paths and local validation commands are in [Distribution](docs/distribution.md).

## Develop

- Read [CONTRIBUTING](CONTRIBUTING.md) and the [documentation index](docs/README.md).
- Read the [architecture](docs/architecture.md), [pack resolver fixtures](docs/pack-fixtures.md) and [implementation milestones](docs/implementation.md).
- Run `npm test` to check marketplace entries, plugin versions and bundled skill references, plus the offline scanner tests.
- Run `npm run scan -- <owner/name> --ref <ref>` to scan a public GitHub repository at one commit. The output contract is in [Scanner output](docs/scanner-output.md). `npm run test:live` checks the pinned Superpowers release over the network.
- Run `node src/cli.ts license <owner/name> --ref <ref>` to list the license evidence for each skill. See [License evidence](docs/license-evidence.md).
- Run `npm run package` to export the two starter ZIPs. Use Node.js 22.18+. The scanner is TypeScript that Node runs directly, so `npm test` needs no npm dependencies. `npm install` adds TypeScript for `npm run typecheck`.

The GitHub manifests use kebab-case identifiers. The repository retains the `developers_became_god` slug.
