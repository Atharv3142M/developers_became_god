# License evidence · `dbg.license/v1`

`dbg-skills license` lists what one commit says about the license of each skill: what the publisher declared, which license files apply, and whether each text is a known license, unmodified.

```sh
dbg-skills license Atharv3142M/developers_became_god --ref main
dbg-skills license <owner/name> --ref <ref> --output license.json
```

It is evidence for a person to read. It is not legal advice, and no status means that you may use, change or share a skill. The command reads the repository the same way as [`scan`](scanner-output.md), at one commit, and runs nothing.

It is a separate document because `dbg.scan/v1` is a published contract that cannot gain fields. The [registry](registry.md#license-evidence) can store it and filter by it.

`dbg-skills plan` collects the same evidence for the skills it would install. It shows a summary, and the lock keeps the status, the license names and the file paths. A missing or unclear license adds a note but never blocks a plan, because `dbg-skills` cannot know how you will use the skill. The license files themselves are installed only when they sit in the skill folder.

## Status

| `status` | Meaning |
| --- | --- |
| `consistent` | At least one license text was recognized, and every text and declaration names the same license. |
| `declared-only` | A name is declared, but no license text was found. |
| `multiple` | The evidence names more than one license. It may be a choice, a mix or a contradiction. A person has to decide. |
| `unrecognized` | A text or declaration is not one the scanner knows, for example a changed or proprietary license. `licenses` can still name one from another file. |
| `none-found` | Everything was read and nothing was found. That is not permission. |
| `incomplete` | Something could not be read, such as a linked or oversized file or a truncated tree. |

## Fields

| Field | Meaning |
| --- | --- |
| `source`, `revision` | The same as in a scan: numeric repository id, ref and full commit. |
| `coverage` | `partial` when anything was left unread, with the reasons in `gaps`. |
| `files` | License and notice files with path, Git blob id, SHA-256 and `spdx`. A notice never gets an `spdx` value. `unread` says why a file was not read. |
| `skills[].declarations` | The `license` value in `SKILL.md` and in the pack's JSON plugin manifests, as written. `spdx` is set only for a name the scanner knows. |
| `skills[].files` | The license and notice files in the skill folder, in a folder above it, and beside or above a shared file it links to. |
| `skills[].digest` | The module digest from the scan. A license file above the skill folder is not part of that digest, so use the commit too when you keep this evidence. |

## How a text is recognized

The title and plain copyright lines are set aside. Case, punctuation, spacing and list numbering are ignored. Every other word has to match the SPDX text, so an added or changed condition makes the text unrecognized. Known texts: 0BSD, Apache-2.0, BSD-2-Clause, BSD-3-Clause, CC0-1.0, ISC, MIT, MIT-0, MPL-2.0 and Unlicense.

Many harmless variants, such as a BSD text that names its author, are therefore `unrecognized`. GPL texts are too, because the text alone does not say whether later versions are allowed.

## What it does not check

- License headers or mentions inside other files, including the README.
- Code copied from elsewhere without its license file.
- YAML plugin manifests and marketplace entries.
- Whether the publisher had the right to choose the license.
