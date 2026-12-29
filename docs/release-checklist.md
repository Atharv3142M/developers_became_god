# Release checklist

## Owner decisions

These block a public release. Nobody else can settle them.

- [ ] License for this repository. Apache-2.0 adds an explicit patent grant and requires notices for changed files. MIT is shorter and has no patent text. Both allow commercial use. ([Issue #2](https://github.com/Atharv3142M/developers_became_god/issues/2))
- [ ] Publisher name, support contact and icon for store listings.
- [ ] Private vulnerability reporting, under **Settings → Security**. Then update `SECURITY.md`.
- [ ] The dependency graph, on the same page. CI can then use GitHub's dependency review as well as `npm audit`.
- [ ] Who may publish tags, and which versions get fixes.

## Third-party components

No runtime dependencies. Development only: `typescript` (Apache-2.0), `@types/node` and `undici-types` (MIT).

## Each release

1. CI is green on the exact commit.
2. `npm run test:live` passes, or the reason it was skipped is recorded.
3. The version matches in `package.json` and all three plugin manifests.
4. `claude plugin validate .` and `claude plugin validate ./plugins/developers-became-god --profile directory` pass.
5. Both archives from `npm run package` install in a fresh profile. Record the host version and operating system.
6. `npm pack` in `dist/npm/`, after `npm run package:npm`, gives a package that installs in an empty project. The build sets `private: true`, so `npm publish` refuses. Change that, and add the license, only after the owner decides.
7. Every command in the README runs from a fresh clone.
8. `CHANGELOG.md` names the changes, any migration and known limits.
9. The release notes list the archive SHA-256 digests.
