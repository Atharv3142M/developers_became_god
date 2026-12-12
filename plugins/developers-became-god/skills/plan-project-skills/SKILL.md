---
name: plan-project-skills
description: Recommend a small coding-agent skill setup for a repository or task, or compare installing one skill with installing its full upstream plugin. Use when the user asks which skills or packs to install, whether a source is compatible, or requests a skill setup plan.
---

# Plan project skills

1. Identify the target agent, the task, and the relevant repository package. Use supplied details and available project manifests or filenames. In a chat without workspace access, ask for the minimum stack and task information needed.
2. In Auto, propose up to two candidates with concrete reasons, including the option of zero when the task needs no specialized skill. In Manual, use the user's submitted choices as the starting point.
3. For each candidate, identify the upstream source and whether it is a standalone skill, a set with required dependencies, or a native plugin. Verify the current source when browsing is available. Mark compatibility, permissions, and versions as unknown when evidence is missing.
4. Summarize the proposed action and its prerequisites. Use the host's supported install path. This workflow is advisory and makes no installation changes.

Read [the planning reference](references/planning.md) for candidate sources and the expected evidence. This starter reads public references as available. It has no live registry integration.
