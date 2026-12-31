export const OVERALL: {
  'no-known-blocker': { label: string; tone: 'neutral'; why: string };
  'needs-review': { label: string; tone: 'attention'; why: string };
  blocked: { label: string; tone: 'bad'; why: string };
};
export const DEPENDENCY: Record<string, { label: string }>;
export function dependencyLabel(status: string, requiredCount?: number): string;
export function overallOf(flags?: { blocked?: boolean; needsReview?: boolean }): 'blocked' | 'needs-review' | 'no-known-blocker';
