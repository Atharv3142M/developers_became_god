// What a security provider gets and gives back. The report around it, the
// exceptions and the policy are the same for every provider.

import type { Closure } from './closure.ts';
import type { SecurityFinding, SecurityReason, SecurityReport } from './types.ts';

/** One provider's result, before exceptions and policy. */
export interface Analysis {
  provider: SecurityReport['provider'];
  state: SecurityReport['state'];
  reasons: SecurityReason[];
  findings: SecurityFinding[];
  /** Set aside by the provider itself. */
  suppressed: Array<{ finding: SecurityFinding; reason: string }>;
  analyzed: number | null;
  omitted: Array<{ path: string; reason: string }>;
  advisories: SecurityReport['advisories'];
  upstream: SecurityReport['upstream'];
  /** Facts that need a person even when the analysis is complete. */
  cautions: string[];
  startedAt: string;
  finishedAt: string;
}

export interface SecurityProvider {
  readonly name: SecurityReport['provider']['name'];
  analyze(closure: Closure, signal?: AbortSignal): Promise<Analysis>;
  /** The result for a closure that could not be established. Nothing is analyzed. */
  refuse(reasons: SecurityReason[]): Analysis;
}

export const NOT_CHECKED: SecurityReport['advisories'] = { state: 'not-checked', mode: null, snapshot: null };

/** An analysis that gave nothing. */
export function emptyAnalysis(provider: Analysis['provider'], state: 'failed' | 'unavailable', reasons: SecurityReason[], startedAt: string): Analysis {
  return {
    provider, state, reasons, findings: [], suppressed: [], analyzed: null, omitted: [],
    advisories: NOT_CHECKED, upstream: { recommendation: null, score: null }, cautions: [],
    startedAt, finishedAt: new Date().toISOString(),
  };
}
