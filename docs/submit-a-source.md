# Submit a skill source

A source is a public GitHub repository that contains skills. DBG reads it at one pinned commit, records what it finds, and can show it in the catalog. This page explains how to ask for that, what DBG checks, and what a listing does not mean.

**A listing is not an endorsement.** DBG does not install, run or recommend a submitted skill because it was submitted. The catalog reports what the repository contains, the license it declares, and what the scanners found. Nobody should trust a skill because it appears here.

## How to submit

1. Open a [Source layout or pack recipe](https://github.com/Atharv3142M/developers_became_god/issues/new?template=source.yml) issue.
2. Give the repository as `owner/name`, and the full 40-character commit SHA you want read. A branch or tag name is not enough, because the listing is pinned to a commit.
3. Say what DBG should report, and give the file and line that show it. For a dependency between skills, point at the line that makes one skill need another.
4. Name the license the repository declares, and the file that declares it. If the repository has no license, say so.
5. Tick whether you maintain the repository. If you do, say so. If you do not, you do not need to explain why you are submitting it.

Do not paste skill bodies, secrets, tokens, or private paths into the issue. Quote at most a short line, and only what a reviewer needs to check the claim.

If you want a repository left out, or a listing corrected, use the publisher option in [CONTRIBUTING.md](../CONTRIBUTING.md#publishers).

## What a maintainer checks

Every submitted source is read as untrusted data. A maintainer uses these commands, which read the repository at the pinned commit through GitHub's API and raw file host. They run nothing from it:

```sh
dbg-skills scan <owner/name> --ref <full-sha>
dbg-skills license <owner/name> --ref <full-sha>
dbg-skills passport <owner/name> --ref <full-sha> --skill <name>
```

- `scan` checks that each file matches its Git blob id at that commit, and records the skills, paths, hashes and dependencies. It refuses symlinks, submodules and path traversal, and marks a scan that hits a size limit as partial. See [Scanner output](scanner-output.md).
- `license` records the license evidence: the files found, the declared license and whether the files agree. See [License evidence](license-evidence.md).
- `passport` prints static checks that point at lines worth reading, such as scripts, hooks or commands that run on load. See [Skill Passport](skill-passport.md).
- `security` can add the optional SkillSpector scan, if a maintainer has installed it. It is not in a sandbox. See [Security scanning](security-scanning.md).

Two checks run by themselves on each submitted issue. Neither reads the repository:

- [`source-submission.yml`](../.github/workflows/source-submission.yml) runs [`scripts/validate-source-submission.ts`](../scripts/validate-source-submission.ts) on the issue text. It checks that the form is complete, that the repository is written as `owner/name`, that the commit is a full 40-character SHA, that the license is an SPDX id DBG records, and that the text holds no credential. Its job summary shows fixed messages only, and ends with "Form complete, not reviewed" when nothing is missing. That wording means the form is complete, not that the submission is correct or safe. An issue that does not use the form is marked "Not checked".
- Neither check clones, fetches, installs or runs the submitted repository. The job has no secrets and no write permission.

A maintainer then reads the skills the submission is about, and runs the commands above on the repository. A bot that posts the results on the issue is **planned, not built**.

## What happens next

A new source is held for a license review before any of its skills are published. The catalog refresh marks it `license-review` until someone reads the license files and accepts them. See [Catalog](catalog.md#refreshing-the-curated-sources).

If the source is accepted, a maintainer adds it to `catalog/sources.json` in a reviewed pull request with its numeric GitHub id and pinned commit. A source whose name now belongs to another id is refused.

A result can be incomplete. A scan that hits a limit is marked partial, and a partial result is not a clean one. DBG reports missing evidence as unknown, unresolved or partial, and never as a pass.

## What a listing does not mean

- It does not mean the skill is safe. A successful scan means the bytes match the commit. Skill text can still tell an agent to do harmful things. Read a skill before you use it.
- It does not mean the license allows you to use, change or share the skill. The license evidence is a record for a person to read, not legal advice.
- It does not mean the publisher has approved DBG, or that DBG has approved the publisher.
- It does not mean a host has installed or run the skill. DBG's host evidence lists what was tested, with versions.

## Removing a source

A publisher can ask to leave the catalog at any time, for any reason. The maintainer adds a `withdrawn` record in a reviewed change. Its skills are left out of the next snapshot. See [Catalog](catalog.md#refreshing-the-curated-sources).
