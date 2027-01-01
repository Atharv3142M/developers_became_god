// Chooses the branch or commit that `npm run check` compares the working tree with.
//
// By default the comparison is origin/main (or main when there is no origin). Work
// on another branch, such as website, sets DBG_CHECK_BASE to that branch. The value
// is passed to git as an argument, never through a shell, and must name an existing
// commit. Anything else is refused, so a typo cannot quietly run the wrong tests.

export type Git = (args: string[]) => string | null;

export type BaseChoice =
  | { kind: 'ok'; ref: string | null; sha: string | null; source: 'DBG_CHECK_BASE' | 'default' }
  | { kind: 'refused'; problem: string };

const DEFAULT_CANDIDATES = ['origin/main', 'main'];

function resolveCommit(ref: string, git: Git): string | null {
  const sha = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return sha === null ? null : sha.trim();
}

export function chooseBase(env: string | undefined, git: Git): BaseChoice {
  if (env !== undefined) {
    if (env === '' || env.startsWith('-') || /\s/.test(env)) {
      return { kind: 'refused', problem: `DBG_CHECK_BASE "${env}" is not a branch or commit name` };
    }
    const sha = resolveCommit(env, git);
    if (sha === null) {
      return { kind: 'refused', problem: `DBG_CHECK_BASE "${env}" does not name a commit in this clone` };
    }
    return { kind: 'ok', ref: env, sha, source: 'DBG_CHECK_BASE' };
  }
  for (const candidate of DEFAULT_CANDIDATES) {
    const sha = resolveCommit(candidate, git);
    if (sha !== null) return { kind: 'ok', ref: candidate, sha, source: 'default' };
  }
  return { kind: 'ok', ref: null, sha: null, source: 'default' };
}
