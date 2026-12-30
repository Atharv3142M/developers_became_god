# Release checklist

## Owner decisions

These block a public release. Nobody else can settle them.

- [x] License: Apache-2.0, chosen by the owner on 2026-12-29.
- [ ] Publisher name, support contact, icon, terms and [privacy text](privacy.md) for store listings. The icon and the privacy text are drafts.
- [ ] Private vulnerability reporting, under **Settings → Security**. Then update `SECURITY.md`.
- [ ] The dependency graph, on the same page. CI can then use GitHub's dependency review as well as `npm audit`.
- [ ] Who may publish tags, and which versions get fixes.

## Third-party components

No runtime dependencies. Development only: `typescript` (Apache-2.0), `@types/node` and `undici-types` (MIT).

## Each release

1. CI is green on the exact commit.
2. `npm run test:live` passes, or the reason it was skipped is recorded.
3. `npm run release:check` passes on a clean checkout. It compares the versions and writes the files with `SHA256SUMS`. `npm run demo:lifecycle` passes too.
4. `claude plugin validate .` and `claude plugin validate ./plugins/developers-became-god --profile directory` pass.
5. The archives from `npm run package` install in a fresh profile. Record the host version and operating system.
6. `npm pack` in `dist/npm/`, after `npm run package:npm`, gives a package that installs in an empty project. The build sets `private: true`, so `npm publish` refuses. Change that only after the owner approves publishing.
7. Every command in the README runs from a fresh clone.
8. `CHANGELOG.md` names the changes, any migration and known limits.
9. The release notes list the commit and the digests from `SHA256SUMS`.
