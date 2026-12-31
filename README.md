# Developers Became God

A planned public registry and local project manager for coding-agent skills. The registry will track upstream changes. The project manager will resolve compatible skills and packs into pinned installs.

**Starter status.** This repo ships a skills-only preview called **Plan Project Skills**, plus GitHub-hosted marketplace manifests for Claude and Codex. The preview recommends a short skill list or helps compare an individual skill with a full plugin. A local registry demo and a project installer work from a clone of this repository. A hosted registry, automatic skill selection and a published package do not exist yet.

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

## Try the registry demo

```sh
npm run demo
```

Open http://127.0.0.1:4173/#q=debugging. The local catalog is built from pinned scans of Superpowers, Addy Osmani's Agent Skills and this repository. Results show each skill's source, pinned commit and dependency status, plus whether it is an individual skill or part of a pack. Open `plan-project-skills` for the steps to load it in Claude Code from a disposable folder. The demo needs Node.js 22.18+ and no accounts or network. Details, the read API and the rules for moving a branch's current version are in [Local registry](docs/registry.md).

## Install skills in a project

From a clone, `npm install --global .` adds the `dbg-skills` command. Then, in your project:

```sh
dbg-skills init
dbg-skills plan Atharv3142M/developers_became_god --ref main --skill plan-project-skills --output plan.json
dbg-skills apply plan.json
```

`npm run demo:lifecycle` shows the whole cycle offline, in about a second, on a synthetic repository.

The plan shows every file before anything is written. The lock pins exact bytes for Claude Code and Codex, `dbg-skills restore` recreates them on another machine, and `dbg-skills revert` undoes the last change. See [Install skills in a project](docs/project.md).

## Develop

- Read [CONTRIBUTING](CONTRIBUTING.md) and the [documentation index](docs/README.md).
- Read the [architecture](docs/architecture.md), [pack resolver fixtures](docs/pack-fixtures.md), [implementation milestones](docs/implementation.md) and [local registry](docs/registry.md).
- Run `npm test` to check marketplace entries, plugin versions and bundled skill references, plus the offline scanner and registry tests.
- Run `npm run scan -- <owner/name> --ref <ref>` to scan a public GitHub repository at one commit. The output contract is in [Scanner output](docs/scanner-output.md). `npm run test:live` checks the pinned Superpowers release over the network.
- Run `dbg-skills license <owner/name> --ref <ref>` to list the license evidence for each skill. See [License evidence](docs/license-evidence.md).
- Run `dbg-skills recommend "<task>"` to get at most two skills from your local catalog for a task, or none when nothing clearly fits. See [Recommendations](docs/recommendations.md).
- Run `dbg-skills mcp` from a host to let your agent search the local catalog. See [MCP server](docs/mcp.md).
- Run `dbg-skills passport <owner/name> --ref <ref> --skill <name>` to see everything known about one skill: digests, license, scripts, suspicious lines and what nobody has checked. See [Skill Passport](docs/skill-passport.md).
- Run `npm run demo` for the local registry and catalog. `npm run registry -- ingest <scan.json>` records more scans. See [Local registry](docs/registry.md).
- Run `npm run package` to export the two starter ZIPs. Use Node.js 22.18+. The scanner is TypeScript that Node runs directly, so only `npm run typecheck`, `npm run package:npm` and the npm package test need `npm ci` first. `npm run package:npm` compiles the installable npm package into `dist/npm/`. It is not published.

Developers Became God is licensed under the [Apache License 2.0](LICENSE). Skills you install with it keep their own licenses. The demo catalog holds short pieces of two MIT-licensed projects, listed in the [notices](THIRD_PARTY_NOTICES.md).

The GitHub manifests use kebab-case identifiers. The repository retains the `developers_became_god` slug.
