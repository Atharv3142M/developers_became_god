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
| `held-out-3` | 90 | 30 | Held out, written for the 70% target. Measured once; the current ranking was kept (see below). |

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

### Result on held-out-3, 2026-12-31

Written by an AI agent from the demo seed's skill names and descriptions. It did not read the ranking, the other evaluation sets or the tests. Its labels were checked only against the catalog, so they are not confirmed by a person.

| Ranking | Tasks | Right skill first | In the first three | Recall@5 | MRR | nDCG@5 | Answered when nothing fits |
| --- | --- | --- | --- | --- | --- | --- | --- |
| catalog search | held-out-3 | 0 of 60 | 0 of 60 | 0 | 0 | 0 | 0 of 30 |
| BM25 | held-out-3 | 43 of 60 | 50 of 60 | 0.825 | 0.791 | 0.77 | 25 of 30 |
| fields and topics | held-out-3 | 44 of 60 | 54 of 60 | 0.933 | 0.831 | 0.837 | 26 of 30 |
| BM25 with limits | held-out-3 | 34 of 60 | 36 of 60 | 0.558 | 0.583 | 0.558 | 2 of 30 |
| recommend | held-out-3 | 37 of 60 | 38 of 60 | 0.592 | 0.625 | 0.595 | 1 of 30 |

The same numbers, one ranking at a time:

| Ranking | Right skill first | Wrong skill first | Answered when nothing fits |
| --- | --- | --- | --- |
| current limits (`strength` 1.4, `lead` 1.1) | 37 of 60 (62%) | 8 | 1 of 30 |
| candidate (`strength` 1.2, `lead` 1.0) | 39 of 60 (65%) | 13 | 3 of 30 |

- The candidate was chosen on `tune` and `tune-extra` only. It gained 2 tasks here, which is inside the noise for 60 tasks, and it was wrong first 5 more times.
- Under the rule above, the current ranking scores 27 and the candidate 20. So the current limits are kept, and `LIMITS` is unchanged.
- **Neither ranking that stays silent when nothing fits reaches 70%.** The current limits get 62% and the candidate 65%. Without limits, `fields and topics` gets 73%, but it answers 26 of 30 tasks that nothing fits. A ranking that answers everything can't be shown to users as is, so the 70% goal is not met on a set with safe abstention. Release notes should say so.
- `held-out-2` gave 49% for the same unlimited ranking, against 73% here. Two sets of the same size can differ by this much, so no single set should be trusted for a headline number.
- This set has now been read, so it can't decide a later change. The next ranking change needs a new unseen set.

### Result on held-out-4, the 597-skill catalog

`held-out-4` has 90 requests (60 with a fitting skill, 30 without). They were written by an AI agent from the names and descriptions in the 597-skill catalog only, and then frozen by SHA-256 `31a58176ee8e34c42d03d3019818aef2dc51ef4ae61aef37e72892b85602f584`. Nothing was tuned on it. The labels were checked against names and descriptions, not against the upstream repositories.

| Ranking | Right skill first | Wrong skill first | Answered when nothing fits |
| --- | --- | --- | --- |
| current limits (`strength` 1.4, `lead` 1.1) | 29 of 60 (48%) | 21 | 2 of 30 |
| candidate (`strength` 1.2, `lead` 1.0) | 33 of 60 (55%) | 27 | 6 of 30 |
| no limits | 33 of 60 (55%) | 27 | 15 of 30 |

- With the larger catalog, every ranking is worse than on the 42-skill sets. The current limits fall from 62% to 48%.
- The candidate fails the 10% limit on no-fit tasks, so it is not used. The current limits stay.
- **The 70% goal is not met on the 597-skill catalog, with or without safe abstention.**
- For 1.0.0, `recommend` is experimental. Its numbers in the release notes are 48% right first on this catalog, with 2 of 30 no-fit answers. Atharv or the lead may change that status.
- The next step is a labelled tuning set on the 597 skills, kept separate from every held-out set. Misses will be sorted by cause (near-duplicate skills, missing synonyms, weak descriptions, wrong technology), and any request where several skills fit equally well will list all of them as right answers. Then one new frozen set is measured. This may land after 1.0.0.
- This set is spent, like the others.

### Baseline on the shipped 579-skill catalog, 2027-01-01

`node scripts/eval-catalog-ranking.ts --set <name>` reads the listings in `catalog/catalog.json`. Two measures are given:

- **Ranking top-1**: the first skill of the ranking is right. No silence is allowed.
- **Decided right**: the recommendation answers, and the answer is right. Silence on a request with a fitting skill counts as a miss.

A right answer is matched in one of two ways:

- **Id** (the earlier measure, kept with `--matching id`): the answer's id is one of the right ids.
- **Digest** (the default): the answer has the same `digest` as a right skill. The digest is the skill's content hash in the catalog. A listing with a different id but the same digest is a copy and counts as right. Same name alone, or a similar description, is not enough. Two listings with one name and different digests are different skills.

#### The change in measurement on `held-out-4`

The 48% figure was measured on the 597 listings, with id matching. Three things differ from the 579-listing figure, and each is shown separately here.

| Step | Listings | Matching | Fitting requests | Decided right | Share |
| --- | --- | --- | --- | --- | --- |
| Earlier measure (cannot be rerun from this repository, which does not hold the 597-listing snapshot) | 597 | id | 60 | 29 | 48% |
| Same measure on the shipped catalog | 579 | id | 59 | 28 | 47% |
| Copies counted as right | 579 | digest | 59 | 37 | 63% |

- **Catalog size.** One request dropped out: `held4-89`. Its only right skill, `pdf`, is one of the 18 listings removed for license evidence. Under the earlier measure that request was answered right, so it is now a request with one fewer right answer. It is counted as nothing-fits, and the no-fit count goes from 30 to 31.
- **Copies.** Counting a copy of the right skill as right adds 9 right answers on the same 59 requests. That is the whole of the rise from 47% to 63%.
- **This is a change in measurement, not an improvement.** No ranking changed. The 63% is the same ranking scored with copies counted as right.

Public text keeps the 48% figure with its snapshot (597 listings) and the label "experimental" until a fresh held-out set is measured.

#### Other figures

| Set | Role | Fitting requests | Ranking top-1 | Decided right | Decided wrong | In the first three | MRR | nDCG@5 | No-fit answered |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `tune-597` | development. Earlier experiments used it | 114 | 98 (86%) | 84 (74%) | 8 | 110 | 0.916 | 0.909 | 20 of 36 |
| `held-out-4` | spent. Measured again here only for the baseline | 59 | 43 (73%) | 37 (63%) | 12 | 51 | 0.811 | 0.822 | 4 of 31 |

- Six `tune-597` requests had their right skills only among the 18 removed listings. They now count as nothing-fits, which is why that set has 36 no-fit requests.
- The 70% target is not met on the spent set, which is the one that counts. `tune-597` is not a held-out set, so its 74% is not a result.
- The labels were written by an AI agent and have not been checked by a person. The 20 least-agreed labels are in `docs/tuning-597-hard-labels.md`.
- A new tuning step needs a fresh held-out set. `held-out-4` is spent, and so is `tune-597` for any experiment that was guided by it.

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
| 2026-12-31 | `held-out-3` | Written by an AI agent from the demo seed only, then frozen by hash. Measured once for the current limits and one candidate, which was chosen on the tuning sets. The current limits were kept. |
| 2026-12-31 | `held-out-4` | Written by an AI agent from the 597-skill catalog's names and descriptions only, then frozen by hash. Measured once for three rankings, and the current limits were kept. |
| 2027-01-01 | `held-out-4` | Read again for the baseline on the shipped 579 listings: one run of the current ranking, once with id matching and once with digest matching. The ranking did not change. This counts as a look, and the set stays spent. |

The rule was: use the new ranking if right first, minus wrong first, minus twice the answers when nothing fits, is higher, and if it answers at most 10% of the tasks that nothing fits. It scored 11 against 0.

A test holds the hashes of `held-out-2` and `held-out-3`, so a changed task shows up. `held-out-4` has no such test yet. Its hash is in its section above.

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
