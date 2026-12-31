# Skill Passport · `dbg.passport/v1`

`dbg-skills passport` puts everything DBG knows about one skill at one commit in one document.

```sh
dbg-skills passport Atharv3142M/developers_became_god --ref main --skill plan-project-skills
dbg-skills passport <owner/name> --ref <ref> --skill <name|path> --recipe <file> --output passport.json
```

It prints text for a person. `--json` and `--output` give the JSON document. Upstream files are read as data and never run. The same commit, recipe and scanner version give the same document.

**It is not a safety rating.** There is no score and no "verified" badge. The passport is not signed, and nobody has checked who is behind the publisher's account.

## Fields

| Field | Meaning |
| --- | --- |
| `source`, `revision` | The same as in a [scan](scanner-output.md): numeric repository id, ref and full commit. |
| `scanner.rules` | Version of the static checks. Compare findings only between equal versions. |
| `coverage` | `partial` when anything was left unread, with the reasons in `gaps`. |
| `skill.digest`, `closure.digest` | The skill folder with its linked files, and everything an install would need. |
| `closure` | The skills and files an install needs from the same commit, unresolved references and blockers. |
| `licenses` | The [license evidence](license-evidence.md) of each skill in the closure. |
| `capabilities.privileges` | What files do beyond instructions: scripts, frontmatter that grants something, commands that run on load. The installer blocks these unless the project allows them. |
| `capabilities.mentioned`, `declared` | Host features the text mentions, and those a reviewed recipe says are needed. |
| `capabilities.packHooks` | Hooks of the same pack. Installing only the skill leaves them out. |
| `findings`, `notChecked` | Results of the static checks, and files they could not read as text. |
| `publisher` | The GitHub account. `identity` is always `not-verified`. |
| `security` | What the [saved security reports](security-scanning.md#use-a-report-before-you-install) given with `--security` say, or `null`. |
| `signature`, `hostTests`, `evaluations`, `review` | Always `null` for now, which means nobody recorded one. |
| `decision` | `blocked` when the skill cannot be installed on its own or a security report blocks it, otherwise `needs-review`, with reasons. The command never approves a skill. |

## Static checks

A finding names a rule, a file, the first line and how many lines matched. It is a line to read, not proof of harm. A guide about security can match because it quotes an attack.

| Rule | Points at |
| --- | --- |
| `hidden-characters` | Characters that do not show on screen but that an agent still reads. |
| `hidden-comment` | An HTML comment. A rendered page hides it, but an agent reads it. |
| `overrides-instructions` | Text that tells an agent to ignore other instructions. |
| `hides-from-user` | Text that tells an agent to act without telling or asking the user. |
| `bypasses-approval` | An option that turns off permission prompts or commit checks. |
| `downloads-and-runs` | A command that downloads code and runs it at once. |
| `decodes-and-runs` | A command that decodes hidden text and runs it. |
| `encoded-block` | A long encoded block that a person cannot read. |
| `credential-location` | A place where keys, tokens or passwords are stored. |
| `network-command` | A command that contacts another computer. |
| `broad-delete` | A command that deletes a home or root folder. |

They cover every text file in the closure. Each file is checked line by line, so a command or sentence split over two lines can be missed, and so can other wording, other languages and code that builds a command at run time. **No findings does not mean the skill is safe.**

Invisible characters appear as `\u{…}` in excerpts and in the printed text, so a file cannot hide or reorder what you see. The JSON keeps names and paths exactly as upstream wrote them.

## What was tried

The rules ran on 1,064 files from skills installed on a development machine. They gave 39 findings, most of them ordinary documentation such as a `curl` example. No malicious skill was in that set, so this says something about noise and nothing about how many attacks they catch.
