export const STALE_AFTER_DAYS: number;
export function freshnessAt(checkedAt: string | null | undefined, now?: number): 'fresh' | 'stale' | 'unknown';
