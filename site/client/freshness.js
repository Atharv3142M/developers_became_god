// How old a source's check is, judged on the visitor's own date. The snapshot
// judges its sources only against its newest check, so an old catalog can still
// say "fresh". Pages and the Passport share this rule.

export const STALE_AFTER_DAYS = 14;
const DAY = 86_400_000;

/**
 * `fresh` when the check is no more than 14 days old, `stale` when it is older,
 * and `unknown` when there is no usable check time. A check time in the future
 * (a clock that is wrong) is `unknown`, not `fresh`.
 */
export function freshnessAt(checkedAt, now = Date.now()) {
  if (checkedAt === null || checkedAt === undefined) return 'unknown';
  const then = Date.parse(checkedAt);
  if (Number.isNaN(then) || then > now) return 'unknown';
  return now - then > STALE_AFTER_DAYS * DAY ? 'stale' : 'fresh';
}
