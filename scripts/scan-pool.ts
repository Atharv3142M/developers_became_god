// A small worker pool for the catalog security scan. At most `workers` jobs run at once, never two with the same key,
// and no new job starts after the signal is aborted. Jobs come from `next`, which can wait for work to become ready
// (for example, when the scan has to open a repository first). The result of each job goes to `done` in the order the
// jobs end, so the caller puts results in slots by their own index and the output does not depend on the order.

export interface PoolJob<T, M> {
  /** No two jobs with the same key run at once. The scan uses the skill digest. */
  key: string;
  /** Whatever the caller needs when the job ends. */
  meta: M;
  run: (signal: AbortSignal) => Promise<T>;
}

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

export interface PoolOptions<T, M> {
  workers: number;
  signal: AbortSignal;
  /**
   * The next job to start, given the keys of the jobs running now. `wait` means that none can start yet, and `end`
   * means that no job will come. `wait` is only returned while some job runs, so the pool cannot stall.
   */
  next: (running: ReadonlySet<string>) => Promise<PoolJob<T, M> | 'wait' | 'end'>;
  done: (job: PoolJob<T, M>, outcome: Settled<T>) => void | Promise<void>;
}

/** The largest pool. A scan wider than this would only add load on one machine. */
export const MAX_WORKERS = 8;

export async function runPool<T, M>(options: PoolOptions<T, M>): Promise<void> {
  const { workers, signal } = options;
  if (!Number.isInteger(workers) || workers < 1 || workers > MAX_WORKERS)
    throw new RangeError(`The number of workers must be a whole number from 1 to ${MAX_WORKERS}.`);
  const running = new Map<string, Promise<void>>();
  let ended = false;
  for (;;) {
    while (!ended && !signal.aborted && running.size < workers) {
      const job = await options.next(new Set(running.keys()));
      if (job === 'end') {
        ended = true;
        break;
      }
      if (job === 'wait') {
        if (running.size === 0) throw new Error('The pool has work, but none of it can start.');
        break;
      }
      if (running.has(job.key)) throw new Error(`Two jobs with the key ${job.key} would run at once.`);
      const finished = job
        .run(signal)
        .then(
          (value): Settled<T> => ({ ok: true, value }),
          (error: unknown): Settled<T> => ({ ok: false, error }),
        )
        .then((outcome) => options.done(job, outcome))
        .finally(() => {
          running.delete(job.key);
        });
      // A failing `done` ends the run, with the error; the other jobs still finish and are kept.
      running.set(job.key, finished);
    }
    if (running.size === 0) return;
    await Promise.race(running.values());
  }
}
