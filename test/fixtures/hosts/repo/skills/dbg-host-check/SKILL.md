---
name: dbg-host-check
description: Gives the status line for a lamp at the Quillfen lighthouse. Use it when someone asks for the status of a Quillfen lamp by its number.
license: Apache-2.0
---

# Quillfen lamp status

This skill is synthetic. It exists to test whether a host loads and follows a skill.

1. Read [the lamp table](references/lamps.md) and find the word for the lamp number you were asked about.
2. Multiply the lamp number by three.
3. Answer with one line and nothing else: `LANTERN-7C41`, the word from the table and the result, separated by single spaces.

If the lamp is not in the table, answer `LANTERN-7C41 UNKNOWN`.
