# Contributing

Thank you for looking at DBG. Issues, feedback, pull requests and source submissions are all welcome. Start with the short path that fits what you want to do:

| You want to | Start here |
| --- | --- |
| Report a bug or an unexpected scan result | [Bug report](https://github.com/Atharv3142M/developers_became_god/issues/new?template=bug.yml) |
| Ask DBG to read a skill repository better, or to add one | [Submit a skill source](docs/submit-a-source.md) |
| Fix something small | Pick a [good first issue](https://github.com/Atharv3142M/developers_became_god/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22), then follow the steps below |
| Change something bigger | Open an issue first, so we can agree on the shape before you write code |
| Report a security problem | Do not open an issue. Use [private reporting](SECURITY.md#report-a-vulnerability) |

Public questions and ideas go in GitHub Issues. Private security reports go through GitHub's private vulnerability reporting, as described in [SECURITY.md](SECURITY.md).

## Licensing

DBG is licensed under the [Apache License 2.0](LICENSE). Under section 5 of that license, a contribution you submit on purpose is under the same license unless you say otherwise. Please make sure you have the right to submit what you send.

Three rules follow from that:

- **Do not copy third-party skill bodies into the repository.** Tests use small synthetic fixtures in `test/fixtures/`. Real upstream repositories are referenced by owner, name, numeric id and full commit SHA, and DBG reads them at that commit.
- **Record the license of anything you point DBG at.** A source submission asks for the license that the upstream repository declares. DBG reports what it finds as evidence, not as legal advice. See [License evidence](docs/license-evidence.md).
- **Add third-party material only with a notice.** If a change brings in code, data or assets from elsewhere, list them in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) with their license, and say where they came from in the pull request.

## Set up

You need Node.js 22.18 or later. No build step is needed to run the tests.

```sh
git clone https://github.com/Atharv3142M/developers_became_god
cd developers_became_god
npm ci
npm run check
```

`npm run check` is the command to run before every push. It type-checks and runs the tests that your change can affect. A small change often finishes in well under a minute, and a full test run takes longer. `npm run check:full` runs the checks that CI runs on Linux. One of its steps, `npm audit`, contacts the npm registry. Windows, macOS and the Node.js version matrix run only in CI.

The changed-file checks compare with `origin/main`. On the `website` branch, set `DBG_CHECK_BASE=origin/website` before `npm run check`, so the lint step checks only your changes. The script prints the base it used, and it refuses a value that is not a commit in your clone.

The [architecture overview](docs/architecture.md) explains the design, and [formats](docs/formats.md) lists the published data contracts. Those contracts are versioned, such as `dbg.scan/v1`. Changing what a field means needs a new version.

[AGENTS.md](AGENTS.md) lists the project rules. They apply to people as well as to coding agents. The most important ones:

- Never run, import or render files from an upstream repository. Never follow a URL found in one.
- Only `src/project/` writes to a user's project, and only through a saved plan, the lock or `revert`.
- Report missing evidence as unknown, unresolved or partial. Never turn it into a pass.
- Docs separate what works now from what is planned. Do not document a command before it exists.

## Pull requests

- Keep each pull request to one change and explain why it is needed. The [pull request template](.github/pull_request_template.md) asks for how you tested it.
- Add a regression test that fails without the change. Use a small synthetic fixture in place of a real third-party skill.
- Update the docs for any behavior a user can see.
- Branch names start with `feature/`, `fix/`, `chore/`, `docs/` or `release/`.
- Pull requests target `main`. The website lives on a separate branch and is reviewed there.
- CI runs the tests, typecheck and packaging on Linux, Windows and macOS. Its workflows have read-only permissions, and pull request runs get no repository secrets.
- Every pull request gets a review from a maintainer. The review guidelines are in [Maintainer review](docs/maintainer-review.md), and they are also the best guide for what a reviewer will look for.

Bigger work has its own path. The [public roadmap](docs/development-status.md) shows what is merged, in review and planned. For a larger change, check the roadmap first and then open an issue that links to it.

## Useful contributions

- **A skill source that DBG reads wrongly.** Name the public repository, the full commit SHA, and the file and line that show the problem.
- **A dependency recipe for a skill pack.** Include the upstream file and line that support each edge. See [Pack doctor](docs/pack-doctor.md).
- **What a host did with an installed skill.** Include the host version, operating system and the steps you ran. See [Host testing](docs/host-testing.md).
- **Docs that are wrong or unclear.** A fix that says what happens today is always welcome.
- **Good first issues.** These are small, self-contained tasks, each with the files involved and the check that proves it works.

## Publishers

To have your repository left out of the bundled catalog, or to correct what DBG says about it, open an issue that names the repository. You do not need to give a reason. A publisher's request is handled as described in [Catalog](docs/catalog.md#curated-sources).

## Code of conduct

This project follows the [Code of conduct](CODE_OF_CONDUCT.md).
