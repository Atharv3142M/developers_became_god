// The one set of status words. Home, Explore, the Passport, Security and Packs
// all name a state from here, so the same state has the same name everywhere.
// "No known blocker" is neutral: it never means safe, and it is never a tick.

export const OVERALL = {
  'no-known-blocker': {
    label: 'No known blocker',
    tone: 'neutral',
    why: 'Nothing recorded stops a plan. That is not a finding that the skill is safe.',
  },
  'needs-review': {
    label: 'Needs review',
    tone: 'attention',
    why: 'It mentions a skill that nobody has reviewed, or it ships scripts. A plan stays on hold until a person decides.',
  },
  blocked: {
    label: 'Blocked',
    tone: 'bad',
    why: 'A recorded reason stops the plan. The skill page lists it.',
  },
};

export const DEPENDENCY = {
  standalone: { label: 'None needed' },
  'needs-siblings': { label: 'Needs other skills' },
  'needs-review': { label: 'Dependency review pending' },
  blocked: { label: 'Blocked' },
};

/** The one rule for a skill's overall state. Every page and count uses this, so a state means the same thing everywhere. */
export function overallOf({ blocked = false, needsReview = false } = {}) {
  if (blocked) return 'blocked';
  if (needsReview) return 'needs-review';
  return 'no-known-blocker';
}

/** "Needs 2 skills", with the count, for a dependency that is not reviewed as blocked. */
export function dependencyLabel(status, requiredCount = 0) {
  if (status === 'needs-siblings') return `Needs ${requiredCount} skill${requiredCount === 1 ? '' : 's'}`;
  return DEPENDENCY[status]?.label ?? 'Not recorded';
}
