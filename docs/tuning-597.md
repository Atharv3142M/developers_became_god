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
