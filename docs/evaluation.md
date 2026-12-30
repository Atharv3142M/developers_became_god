# Evaluation

## Finding the right skill

`npm run eval:retrieval` measures how well a ranking finds a fitting skill for a task written in plain words. It runs offline on the bundled demo catalog and gives the same numbers every time.

[`eval/retrieval/tasks.json`](../eval/retrieval/tasks.json) has 48 tasks, eight each for debugging, testing, TypeScript, APIs, security and documentation. A task lists every skill that fits. Nine tasks fit no skill in the catalog, so the right answer there is nothing.

### Baseline, 2026-12-29

42 skills from three repositories.

| Ranking | Tasks | Right skill first | In the first three | Recall@5 | MRR | nDCG@5 | Answered when nothing fits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| catalog search | tune | 0 of 19 | 0 of 19 | 0 | 0 | 0 | 0 of 5 |
| catalog search | test | 0 of 20 | 0 of 20 | 0 | 0 | 0 | 0 of 4 |
| BM25 | tune | 14 of 19 | 16 of 19 | 0.763 | 0.793 | 0.745 | 2 of 5 |
| BM25 | test | 12 of 20 | 15 of 20 | 0.65 | 0.678 | 0.596 | 4 of 4 |

- **The catalog search finds nothing for a whole sentence**, because every word has to match. It is made for one or two keywords, such as `debugging`.
- **BM25** ([`src/routing/rank.ts`](../src/routing/rank.ts)) scores words in a skill's name and description and needs no model. No command uses it yet.
- **BM25 does not know when to stay silent.** It returned something for every test task that no skill fits. It must not install or recommend a skill on its own until that is solved.

### How far to trust this

- The set is small. For 12 of 20, the 95% interval is 39% to 78%, so a difference of a few tasks means nothing.
- An AI agent wrote the tasks and the expected answers after reading the skill descriptions. No person has confirmed them, and the wording may be easier than real requests.
- The split into `tune` and `test` is for later work. Nothing was tuned for these numbers. Choose settings with `tune` only, and report `test`.
- It measures the choice of a skill, not whether the skill helps with the task.

## Not measured yet

- Whether an agent does a task better with a skill than without it. That needs runs on a real host, which cost money or quota, so it waits for the owner.
- Whether a host starts the right skill by itself.
- Tokens and time.
