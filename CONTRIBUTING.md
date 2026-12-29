# Contributing

Issues and feedback are welcome now. **This repository has no license yet**, so please open an issue before writing code. Reuse and code contributions should wait until the owner picks one ([issue #2](https://github.com/Atharv3142M/developers_became_god/issues/2)).

## Set up

You need Node.js 22.18 or later.

```sh
git clone https://github.com/Atharv3142M/developers_became_god
cd developers_became_god
npm ci
npm test
npm run typecheck
```

[AGENTS.md](AGENTS.md) lists the project rules. They apply to people as well as agents.

## Pull requests

- Keep each pull request to one change and explain why it is needed.
- Add a regression test that fails without the change. Use a small synthetic fixture in place of a real third-party skill.
- Update the docs for any behavior a user can see.
- CI runs the tests, typecheck and packaging on Linux, Windows and macOS.

## Useful contributions

- A repository layout the scanner reads incorrectly, with the public repository and commit.
- A reviewed dependency recipe for a skill pack, with the upstream file and line that support each edge.
- What Claude Code or Codex did with an installed skill, with the host version and operating system.

## Publishers

To have your repository left out of the bundled demo data, or to correct what DBG says about it, open an issue that names the repository. You do not need to give a reason.
