# Security scan benchmark

Baseline for the catalog security scan, measured before any change to the scanner.
The same workload is rerun after each change to compare.

## Method

`scripts/bench-security-scan.ts` takes the first 30 standalone skills of the curated
sources in `catalog/sources.json`, in source order, at their pinned commits. For each
skill it times closure selection, the built-in checks and SkillSpector 2.14.0 with the
advisory snapshot in `PyPI/all.zip`. It prints wall time, CPU time of the DBG process,
peak resident memory of the DBG process, throughput, per-skill median and 95th percentile,
and how many results were not complete.

```sh
BENCH_COMMIT=$(git rev-parse --short HEAD) DBG_SKILLSPECTOR=/path/to/skillspector \
  node scripts/bench-security-scan.ts --cache <git cache> --skills 30 --skillspector --advisories <osv folder>
```

"Warm" reuses a git cache that already holds the pinned repositories. "Cold" uses an empty
cache, so each repository is fetched again.

## Machine

Linux, x86-64, 4 CPUs, Node 22, SkillSpector 2.14.0 in a Python 3.13 virtual environment
installed from the committed lock file. Commit is the one recorded in each run.

## Results (commit 1033f34, 30 skills)

| Run | Wall (s) | CPU (s) | Peak RSS (MiB) | Skills/min | Median (ms) | p95 (ms) | Not complete | Closure (s) | SkillSpector (s) |
|---|---|---|---|---|---|---|---|---|---|
| Warm 1 | 140.1 | 12.8 | 155 | 12.85 | 2799 | 12220 | 9 | 64.1 | 71.7 |
| Warm 2 | 134.7 | 12.6 | 154 | 13.36 | 2729 | 11561 | 9 | 62.5 | 67.9 |
| Warm 3 | 136.7 | 12.8 | 154 | 13.16 | 2540 | 11155 | 9 | 63.1 | 69.5 |
| Cold | 130.7 | 11.5 | 146 | 13.77 | 2467 | 11603 | 9 | 58.6 | 67.3 |

Run-to-run variation: wall time within about 7%, throughput within about 6%.

## What these numbers do not include

- CPU and memory are for the DBG process only. SkillSpector runs as child processes,
  and their CPU time and memory are not counted here. Measuring them needs a child-aware
  measurement, which is not in place yet.
- The first 30 skills are one slice of the catalog. Repositories differ in size, so the
  catalog-wide rate will differ.
- "Not complete" counts partial and failed SkillSpector results. Time-outs were not hit in these runs.

## Where the time goes

Closure selection (git reads) takes about 45% of the wall time, and SkillSpector about 50%.
The built-in checks take about 0.1 s. Repository reads take about 4 s in total.
