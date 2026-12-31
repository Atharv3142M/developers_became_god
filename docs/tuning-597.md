# Tuning set for the 597-skill catalog

`eval/retrieval/tune-597.json` has 150 requests for choosing settings on the expanded catalog: 120 with one or more fitting skills (every fitting skill is listed), and 30 with none. An AI agent wrote them from the catalog's names and descriptions. Nothing here is a held-out set, and the file must not be used to report a result. Measure on a new frozen set instead.

## What the current ranking does on it

| Measure | Result |
| --- | --- |
| Right skill first, fitting requests | 100 of 120 (83%) |
| Right skill in the first three | 111 of 120 |
| Wrong skill first, with the current limits | 9 |
| No-fit requests answered | 16 of 30 |

Only 9% of fitting requests repeat the right skill's name, so the high figure is not name echo. Queries share more words with the right skill's description (0.46) than in `held-out-4` (0.38). So this set is easier than real requests, and its accuracy overstates what users will get. `held-out-4` gave 48% on the same catalog.

## Causes of the misses

Of the 20 fitting requests where the right skill was not first:

- **Near-duplicate or wrong winner (18):** the right skill is ranked 2 to 10. Examples: a `stripe-best-practices` answer for a `stripe-apps` request, a `clickhouse-schema-advisor` answer for a `clickhouse-best-practices` request, and an `obsidian-markdown` answer for a `defuddle` request.
- **Weak description (2):** the right skill is ranked below 10.
- **Right skill not matched at all (0):** the vocabulary is not the main problem here.

The larger problem is false answers. On the no-fit requests, the current limits answer 16 of 30.

## Limits alone cannot fix it

A sweep of `strength` and `lead` over the same set finds no setting with both at least 70% right first and at most 10% of no-fit requests answered. For example, `strength` 2.5 and `lead` 1.1 gives 70% right and 9 of 30 false answers. Score limits are not enough. A new abstention signal is needed, and it has to be tested on a new frozen set.

## Things tried on the tuning sets (negative)

Tuning only, nothing measured on a held-out set:

- **Abstention features on tune-597.** Score thresholds, the margin over the second skill, the number of matched words, and the technical-word flag were each tested alone and in pairs. None separates requests with a fitting skill from those without. Each rule that cuts the 30 no-fit answers also cuts right answers by a similar share.
- **The same features on the 42-skill tuning sets.** A score of at least 4 keeps 48 of 69 right first (70%) and answers 3 of 31 no-fit requests. That rule works on the small catalog, but on the 597 skills it still answers 27 of 30 no-fit requests, so it does not carry over.
- **A near-duplicate rule.** When the top two skills share a first name token, pick the one whose name matches more of the request's words. On tune-597 this gives 99 of 120 right first, against 100 without it. It is not used.

Caveat on the labels: with 597 skills, some "no fit" requests may have a plausible skill that nobody listed. That would make some of the 30 no-fit requests and the 18 near-duplicate misses partly label errors. A person should check a sample before the set is used for any headline number.

## Copies and label checks (written before the second labelling pass was read)

- **Copies.** 129 of the 597 skills have the same content digest as another skill. They are 468 distinct digests. A result counts as right when its content digest matches a right label's, not only its id. With the current limits, copy-aware scoring moves the decided answers from 86 to 89 right of 120, and no-fit answers stay at 16 of 30.
- **Second labelling pass.** A second agent labelled the same 150 requests against the same catalog, blind to the first labels and to the ranking.
- **Rule, fixed before reading the second pass.** A request is scored as fitting only where both passes list at least one skill. Where the passes disagree on whether anything fits, the request is set aside as contested and listed for a person to check. Each skill counts as right only if both passes list it, with copies matched by digest.

## Catalog version note

The catalog lane's current snapshot lists 579 skills, not 597. The 18 skills it leaves out lack license evidence. Its 450 distinct contents and 129 extra copies match the 597 snapshot used here, minus those 18. Every figure in this document, including the 48% from `held-out-4`, was measured on the 597-skill snapshot. They are not figures for the published 579-skill catalog.

Of the 90 `held-out-4` requests, one has a right answer among the 18 dropped skills: `held4-89`, whose only right skill is `pdf`. On the 579-skill catalog that request would count as one with nothing to fit. The frozen set was not rerun, so the 48% figure stands as the 597-skill result.

## Result of the second labelling pass

- The second pass was written by an AI agent that did not see the first labels or the ranking, from the same catalog and the same rules.
- It disagreed with the first pass on 1 request about whether anything fits, and on the skills for 20 more. Of the 150 requests, 119 have a fitting skill in both passes, and 30 have none in both.
- On the 119 agreed requests, the current limits put a right skill first in 89 (75%), answered 95, and answered 16 of the 30 that nothing fits. The counts use copy-aware matching.
- These figures are a best case. Both passes were made the same way, so their agreement does not show the labels are right. The 20 least-agreed labels are in `docs/tuning-597-hard-labels.md` for a person to check. Nothing there has been checked by a person yet.
- Neither idea from the earlier section helped on the tuning sets, so no new frozen set is measured. `recommend` stays experimental for 1.0.0, with the 48% result from `held-out-4` as the figure in the release notes.
