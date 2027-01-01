# Maintainer review

This page is for the person who reviews and merges changes. Contributors can read it to see what a review will check.

Every change to `main` gets a review and passing checks. Nothing is merged on a green check alone, and a red check is never retried until it turns green.

## Before you look at the code

- **Read the description.** It should say what changed and why, and name the tests that were run. If it says a check was not run, that is fine. Ask for the check, or record it as not run.
- **Check the scope.** One change per pull request. A refactor, a feature and a docs change in one pull request should be split.
- **Check the branch and target.** Branches start with `feature/`, `fix/`, `chore/` or `docs/`. Core work targets `main`. Website work targets the `website` branch and is reviewed there.
- **Check the author.** Commits are made as the project owner, with the contributor or an assistant as co-author where that applies. No personal email address should appear in a commit.

## Checks that must pass

- `npm run check` locally, before the push. It is the fast path and must pass on the final commit.
- The CI workflow on Linux and Windows for every Node.js version in its matrix, and the macOS job. A cancelled job is not a pass. Ask for it to run again, or push a real change.
- Formatting, lint and the credential scan on changed files. Never format files the change did not touch.
- For a change to a published contract (`dbg.scan/v1`, `dbg.catalog/v1`, the lock, plans and passports), a new schema version, and output that stays byte-identical for the same commit and inputs.

Never weaken a test, a required check or a protection to make a change pass. If a test is wrong, fix the test with a reason in the pull request, and ask for a second reviewer.

## What to look for in the code

- **Untrusted input.** Any path, URL, name or file from an upstream repository is data. Look for paths built by joining strings, for symlink and traversal handling, for redirects, and for any code that runs, imports or renders an upstream file. None may appear.
- **Writes to user projects.** Only `src/project/` writes there, and only through a saved plan, the lock or `revert`. A write must never overwrite or delete a file the user edited.
- **Missing evidence.** A failed, partial, timed-out or unavailable check must say so. It must not appear as a pass, a clean scan or a safe result.
- **Network and processes.** A new outbound request, a new host, or a new child process needs a note in the description and a test. DBG starts a program only when a person asks for one.
- **Fixtures.** Tests use small synthetic fixtures. A real third-party skill body must not be copied into `test/fixtures/`.
- **Dependencies.** A runtime dependency needs a stated reason, its license and a lockfile entry. The project has none today, so a new one is a decision for the owner.
- **Docs.** Docs separate what works now from what is planned. A command must exist before it is documented. `docs.test.ts` checks links and commands; read its failures rather than loosening them.
- **Licensing.** New third-party material needs an entry in `THIRD_PARTY_NOTICES.md` with its license and source.

## Security-sensitive changes

These need a second reviewer who did not write the change, and a written note of the risk in the description:

- anything in `src/security/`, `src/scanner/`, `src/trust/` or `src/project/`
- workflow files in `.github/workflows/`, including a change to permissions, triggers or pinned action versions
- anything that accepts a submission from outside the project

Workflows that run on pull requests from outside must never receive secrets or write access. Pin actions to a full commit SHA.

## Merging

- Merge when every required check passes on the final commit, the review is done, and the description matches the change.
- Use a squash merge unless the history has a reason to be kept.
- After a merge, delete the branch and any worktree made for it.
- Never force-push to `main` or `website`, and never rewrite history on someone else's branch.

## Things that are not for a pull request to decide

- Publishing a release, a tag, or an npm package.
- Submitting to a marketplace.
- Spending money, or adding paid infrastructure or runners.
- Changing the license.
- Final privacy or terms text.
- Security settings on the repository.

These need the project owner's explicit approval, whatever a pull request says.

## When to ask for changes

Ask for changes, rather than fixing them yourself, when the change is correct but unclear, untested, or larger than its title. Say what would make it mergeable. Give a reason that points at the code, the rule in [AGENTS.md](../AGENTS.md), or the check that failed.
