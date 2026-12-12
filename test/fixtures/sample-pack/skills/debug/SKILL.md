---
name: debug
description: Use when a test fails or behavior is unexpected, before proposing a fix.
---

# Debug

1. Reproduce the failure and read the full error.
2. Trace the bad value back to its source. Follow [the trace guide](references/trace-guide.md).
3. Fix the root cause.
4. Before you report success, use the `verify` skill ([verify](../verify/SKILL.md)).
