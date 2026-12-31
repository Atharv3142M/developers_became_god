# Pack Doctor · `dbg.explain/v1`

Many skills come in a pack and lean on each other. `dbg-skills explain` shows what a skill needs from its pack, why, and whether you can install it without the rest.

```sh
dbg-skills explain obra/superpowers --ref v7.1.0 --skill systematic-debugging --recipe recipes/superpowers-7.1.0.recipe.json
```

Give `--skill` several names, separated by commas, to see them together. It reads one commit from GitHub as data. It installs nothing, runs nothing and writes nothing. `--json` prints the document below.

Part of the answer for that command:

```text
Can be installed without the rest of the pack, if the project allows what it does beyond giving instructions ("allowPrivileged").
2 more skills come along, from the same commit.
Which skills are required was decided by the recipe superpowers-7.1.0. Reviewed by: AI agent draft, not confirmed by a person.

What needs what:
  systematic-debugging
    requires test-driven-development (skills/systematic-debugging/SKILL.md:177): Phase 4 uses it to write the failing test.
      goes well with writing-skills, which is optional and left out (skills/test-driven-development/writing-good-tests.md:51): Mentioned only for testing documents that instruct agents.
    requires verification-before-completion (skills/systematic-debugging/SKILL.md:189): Phase 4 uses it before claiming success.
```

The rest lists shared files, the license evidence and abilities of each skill, what is left out, and what the publisher's plugin would install instead.

## The answer

| `verdict` | Meaning | Exit code |
| --- | --- | --- |
| `installable` | Nothing in the pack stands in the way. | 0 |
| `needs-consent` | The same, once the project sets `allowPrivileged`. A skill has scripts or something else beyond instructions. | 0 |
| `needs-review` | The skill mentions others, and nobody has reviewed whether it needs them. Pass a [recipe](scanner-output.md#dependencies). | 3 |
| `native-only` | Some of its files can't be installed apart from the pack, and the pack has a plugin. | 3 |
| `blocked` | A required skill is missing, two skills conflict, skills require each other in a circle, a file could not be read, or a signer you trust revoked it. Also when files can't be installed apart from the pack and there is no plugin. | 3 |

The blockers come from the same code as `dbg-skills plan`, so the two agree about the pack. `plan` can still find problems in your project, such as another skill with the same name.

## How skills are linked

| `links[].kind` | Meaning | Installed too? |
| --- | --- | --- |
| `requires` | A reviewed recipe says it is needed. | Yes, from the same commit |
| `recommends` | A reviewed recipe says it is optional. | No |
| `conflicts` | A reviewed recipe says the two don't go together. | Blocks when both would be installed |
| `unreviewed` | The text mentions it. Nobody has said more. | Blocks until someone reviews it |

`evidence` names the lines that mention the other skill, and `note` is the recipe's reason. A link is only as good as the review behind it, so the answer names the reviewer.

## Fields

| Field | Meaning |
| --- | --- |
| `source`, `revision`, `recipe` | The same as in a [scan](scanner-output.md). |
| `coverage` | `partial` when the repository was not read completely. |
| `skills` | Every skill that would be installed. `requested` is false when it only comes along, and `requiredBy` says for which skills. |
| `skills[].needsFromHost`, `mentionsFromHost` | Host features that a recipe says are needed, and those the text only mentions. |
| `skills[].privileges`, `license` | What it does beyond instructions, and its [license evidence](license-evidence.md). |
| `sharedFiles` | Files outside every skill folder, and which skills use them. |
| `nativePlugins` | What the publisher's plugin for each host contains: skills, hooks, MCP servers, commands and agents. The host decides its version, so the lock can't pin it. |
| `leftOut` | Skills and hooks of the pack that an install of only these skills does not include. |

## What it does not tell you

- Whether a skill is safe, or works well without the rest of its pack. Nobody ran it.
- Whether the publisher's plugin works. It only lists what the plugin contains.
- Links that the text does not name, unless a recipe adds them.
