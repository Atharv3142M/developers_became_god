# Evaluation

## Finding the right skill

`npm run eval:retrieval` measures how well a ranking finds a fitting skill for a task written in plain words. It runs offline on the bundled demo catalog and gives the same numbers every time.

There are four task sets in [`eval/retrieval/`](../eval/retrieval/). A task lists every skill that fits. Some fit no skill in the catalog, so the right answer there is nothing.

| Set | Tasks | No skill fits | Use |
| --- | --- | --- | --- |
| `tune` | 24 | 5 | Choosing words and limits |
| `tune-extra` | 76 | 26 | Choosing words and limits |
| `test` | 24 | 4 | Held out at first. Its tasks have been read since, so it no longer counts as unseen. |
| `held-out-2` | 66 | 19 | Held out. It decided which ranking is used. |

`npm run eval:retrieval -- --set tune` measures one set.

### Result on unseen tasks, 2026-12-31

42 skills from three repositories. `recommend` is the ranking that `dbg-skills recommend` uses. `BM25 with limits` is the one it used until 1.0.0-rc.1.

| Ranking | Tasks | Right skill first | In the first three | Recall@5 | MRR | nDCG@5 | Answered when nothing fits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| recommend | held-out-2 | 18 of 47 | 19 of 47 | 0.319 | 0.394 | 0.333 | 1 of 19 |
| BM25 with limits | held-out-2 | 9 of 47 | 9 of 47 | 0.142 | 0.191 | 0.152 | 2 of 19 |
| fields and topics | held-out-2 | 23 of 47 | 35 of 47 | 0.713 | 0.637 | 0.607 | 12 of 19 |
| BM25 | held-out-2 | 16 of 47 | 28 of 47 | 0.553 | 0.475 | 0.433 | 12 of 19 |
| catalog search | held-out-2 | 0 of 47 | 0 of 47 | 0 | 0 | 0 | 0 of 19 |

- **The new ranking is right twice as often as the former one**: 18 of 47 (38%, 95% interval 26% to 53%) against 9 of 47 (19%, 10% to 33%). It found all 9 that the former one found, and 9 more.
- **It misses the goal of 70%.** Without limits, the best skill comes first in 23 of 47 tasks (49%), so other limits alone can't reach it.
- **When a skill fits, it stays silent on about half of the tasks** (24 of 47). It answered 23 and put a wrong skill first in 5 of them. The former ranking answered 14 and was wrong in 5.
- **When nothing fits, it answered 1 of 19** (5%, 95% interval 1% to 25%). The goal is at most 10%, and this set is too small to show that it is met.
- **The catalog search finds nothing for a whole sentence**, because every word has to match. It is made for one or two keywords, such as `debugging`.

### How the rankings work

- **BM25** ([`rank.ts`](../src/routing/rank.ts)) scores words in a skill's name and description. It needs no model.
- **Fields and topics** ([`match.ts`](../src/routing/match.ts)) scores the name and the description separately, cuts word endings, and also counts words about the same topic. The topics are in [`vocabulary.ts`](../src/routing/vocabulary.ts), a list written by hand that names no skill.
- **With limits** means that a ranking answers only when a match is clear. See [how it decides](recommendations.md#how-it-decides).

### On the other sets

The words and limits were chosen with the two `tune` sets, so those numbers are too good.

| Ranking | Tasks | Right skill first | In the first three | Recall@5 | MRR | nDCG@5 | Answered when nothing fits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| recommend | tune | 15 of 19 | 15 of 19 | 0.711 | 0.789 | 0.728 | 0 of 5 |
| recommend | tune-extra | 31 of 50 | 32 of 50 | 0.587 | 0.63 | 0.591 | 0 of 26 |
| recommend | test | 13 of 20 | 13 of 20 | 0.483 | 0.65 | 0.52 | 0 of 4 |
| BM25 with limits | tune | 11 of 19 | 11 of 19 | 0.526 | 0.579 | 0.538 | 0 of 5 |
| BM25 with limits | tune-extra | 16 of 50 | 17 of 50 | 0.317 | 0.33 | 0.317 | 2 of 26 |
| BM25 with limits | test | 11 of 20 | 11 of 20 | 0.396 | 0.55 | 0.428 | 0 of 4 |
| fields and topics | tune | 17 of 19 | 18 of 19 | 0.895 | 0.912 | 0.882 | 2 of 5 |
| fields and topics | tune-extra | 35 of 50 | 45 of 50 | 0.89 | 0.795 | 0.806 | 24 of 26 |
| fields and topics | test | 15 of 20 | 16 of 20 | 0.763 | 0.796 | 0.725 | 4 of 4 |
| BM25 | tune | 14 of 19 | 16 of 19 | 0.763 | 0.793 | 0.745 | 2 of 5 |
| BM25 | tune-extra | 23 of 50 | 32 of 50 | 0.62 | 0.567 | 0.543 | 23 of 26 |
| BM25 | test | 12 of 20 | 15 of 20 | 0.65 | 0.678 | 0.596 | 4 of 4 |
| catalog search | tune | 0 of 19 | 0 of 19 | 0 | 0 | 0 | 0 of 5 |
| catalog search | tune-extra | 0 of 50 | 0 of 50 | 0 | 0 | 0 | 0 of 26 |
| catalog search | test | 0 of 20 | 0 of 20 | 0 | 0 | 0 | 0 of 4 |

### Log of held-out looks

| Date | Set | What happened |
| --- | --- | --- |
| 2026-12-29 | `test` | Read for BM25 without limits, and once for the limits, which were chosen on `tune`. |
| 2026-12-31 | `test` | A first version of the new ranking was read once: 10 of 20 right first, 0 of 4 answered when nothing fits. That was no better than the former one, and it was dropped. |
| 2026-12-31 | `test` | Two leaks. An AI agent saw part of one task and added two words because of it. They were taken out again. Later the agent that chose the final limits had read the whole file. So this set decides nothing any more. |
| 2026-12-31 | `held-out-2` | Written by another agent, which wrote the requests before it saw the catalog and had not seen the ranking. The ranking, the limits and the rule for choosing were committed first, then the set was measured once. |

The rule was: use the new ranking if right first, minus wrong first, minus twice the answers when nothing fits, is higher, and if it answers at most 10% of the tasks that nothing fits. It scored 11 against 0.

A test holds the hash of both held-out sets, so a changed task shows up.

### How far to trust this

- The sets are small, and all of them use the same 42 skills. A larger catalog will be harder.
- AI agents wrote the tasks and the expected answers. No person has confirmed them.
- In `held-out-2`, 14 of 110 requests were dropped because it was unclear what fits, so it is a little easier than real requests. Fitting tasks were sampled at random. All 19 without a fitting skill were kept, so their share says nothing about real use.
- `held-out-2` has now been measured. The next change to the ranking needs a new unseen set.
- It measures the choice of a skill, not whether the skill helps with the task. In the demo catalog most skills are then left out, because nobody has reviewed their dependencies.

## Not measured yet

- Whether an agent does a task better with a skill than without it. That needs runs on a real host, which cost money or quota, so it waits for the owner.
- Whether a host starts the right skill by itself.
- Tokens and time.
