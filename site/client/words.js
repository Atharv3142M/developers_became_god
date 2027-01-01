// What each recorded state is called, and what it means. Every page uses these
// words, so a state has the same name everywhere.

export const NEEDS = {
  standalone: { label: 'None needed', why: 'No other skill is required, and no unexplained mention of one was found.' },
  'needs-siblings': { label: 'Needs other skills', why: 'It has to be installed together with other skills from the same commit.' },
  'needs-review': { label: 'Mentions another skill', why: 'It names another skill, and nobody has checked whether it is needed. The plan stays on hold until someone decides.' },
  blocked: { label: 'Blocked', why: 'DBG refuses to plan this skill by itself. Its page lists the reasons.' },
};

export const LICENSE = {
  consistent: { label: 'License text found', why: 'A known license text was found, and everything else names the same license.' },
  'declared-only': { label: 'Declared, no text', why: 'The publisher names a license, but no license text was found.' },
  multiple: { label: 'Several licenses', why: 'The evidence names more than one license. A person has to decide what that means.' },
  unrecognized: { label: 'Not recognized', why: 'A license text or name is not one that DBG knows.' },
  'none-found': { label: 'None found', why: 'Everything was read and no license was found. That is not permission.' },
  incomplete: { label: 'Not fully read', why: 'Something that could name a license was not read.' },
  'not-recorded': { label: 'Not recorded', why: 'Nobody collected license evidence for this commit. It says nothing about whether there is a license.' },
};

export const SCAN = {
  blocked: { label: 'Blocking findings', why: 'At least one finding is serious enough that the policy blocks the skill.' },
  'needs-review': { label: 'Findings to review', why: 'The scan has findings or gaps that a person has to look at.' },
  complete: { label: 'Scan finished, nothing blocking', why: 'SkillSpector and the built-in checks covered every file and found nothing that blocks. That does not make the skill safe.' },
  builtin: { label: 'Built-in checks only; SkillSpector not finished', why: 'Only the built-in checks have finished for this version. SkillSpector has not, so this is not a full scan. That does not make the skill safe.' },
  partial: { label: 'Partly scanned', why: 'The scan did not cover every file, so its result says little.' },
  failed: { label: 'Scan gave no result', why: 'The scanner failed or was not available. That is not a clean result.' },
  expired: { label: 'Scan out of date', why: 'The result had expired when the sources were last checked.' },
  none: { label: 'Not scanned', why: 'Nobody has recorded a security scan of this version. That is neither good nor bad.' },
};

/** Whether the checks that ran found anything. Shown beside the completeness of the scan, never instead of it. */
export const FINDINGS = {
  found: { label: 'Findings detected', why: 'The checks that ran reported at least one finding for this version. Read them on the skill page.' },
  none: { label: 'No findings under the checks that ran', why: 'The checks that ran reported no findings. Checks that did not run, or files they did not cover, are not part of this.' },
  incomplete: { label: 'Findings may be incomplete', why: 'Not every check finished, or the evidence has expired, so there may be more findings than are shown. Nothing here says the skill is clean.' },
  unknown: { label: 'Findings not assessed', why: 'No finished check reported on this version, so nothing can be said about its findings.' },
};

/** Fixed text for each dependency blocker code. The stored message can name a path from the skill's own files, so it is not shown. */
export const BLOCKER = {
  'dangling-reference': 'A link in the skill points to a file that is not in the repository at this commit. The file was not analyzed.',
  'reference-outside-repository': 'A link in the skill points outside the repository. What it points to was not analyzed.',
};

export function blockerText(code) {
  return BLOCKER[code] ?? 'A dependency blocker was recorded for this version. Its details are not shown here.';
}

export const VERSION = {
  current: { label: 'Current', why: 'This is the version that the followed branch or release had when it was last checked.' },
  'not-current': { label: 'Not current', why: 'A newer state of the source exists, or the order of versions could not be proven.' },
  'removed-upstream': { label: 'Removed upstream', why: 'The newest complete read of the source no longer has this skill.' },
};

export const FRESHNESS = {
  fresh: { label: 'Checked on time', why: 'The source was checked within the time set for it.' },
  stale: { label: 'Check overdue', why: 'The source was not checked within the time set for it, so newer versions may exist.' },
  unknown: { label: 'Check time unknown', why: 'No check time was recorded for this source.' },
};

export const COVERAGE = {
  complete: { label: 'Read completely', why: 'Every file that matters was read at this commit.' },
  partial: { label: 'Read partly', why: 'Something at this commit was not read. The gaps are listed.' },
};

export const REVIEW = {
  'approved-standalone': { label: 'Reviewed: approved alone', why: 'A person looked at exactly these bytes and recorded that the skill can be used alone.' },
  rejected: { label: 'Reviewed: rejected', why: 'A person looked at exactly these bytes and rejected the skill.' },
  none: { label: 'Not reviewed', why: 'No person has recorded a review of this version.' },
};

export const HOSTS = { 'claude-code': 'Claude Code', codex: 'Codex' };

export const HOST_EVIDENCE = {
  untested: { label: 'Untested', why: 'No test of this version was recorded. It may or may not work.' },
  listed: { label: 'Listed', why: 'In a recorded test, the host listed the skill. Nobody recorded a run.' },
  ran: { label: 'Ran', why: 'In a recorded test, the host ran the skill when asked.' },
};

export const PROVIDERS = { 'dbg-static': 'DBG static checks', skillspector: 'NVIDIA SkillSpector' };

export const PROVIDER_STATE = {
  complete: { label: 'Complete', why: 'Every staged file was analyzed.' },
  partial: { label: 'Partial', why: 'It ran, but something in scope was not analyzed.' },
  failed: { label: 'Failed', why: 'It ran and gave nothing that can be trusted.' },
  unavailable: { label: 'Unavailable', why: 'It was not installed, or not in a supported version.' },
};

export const DECISION = {
  blocked: { label: 'Blocked', why: 'The policy refuses this version.' },
  'needs-review': { label: 'Needs review', why: 'A person has to decide.' },
  'no-blocking-findings': { label: 'No blocking findings', why: 'The policy found no reason to refuse. That is not an approval and does not mean safe.' },
};

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info', 'unknown'];

export const CHANGE = {
  'source-added': 'Source added',
  'version-changed': 'New version',
  'skill-added': 'Skill added',
  'skill-removed': 'Skill removed',
  held: 'Update held back',
  reviewed: 'Review recorded',
  withdrawn: 'Source withdrawn',
};

export const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function needsLabel(status, requires) {
  return status === 'needs-siblings' && requires > 0 ? `Needs ${count(requires, 'other skill')}` : NEEDS[status].label;
}

/** Facet value: an SPDX id when the evidence agrees on one, otherwise the state. */
export function licenseKey(license) {
  if (!license) return 'not-recorded';
  return license.status === 'consistent' && license.licenses.length === 1 ? license.licenses[0] : license.status;
}

export const licenseLabel = (key) => (Object.hasOwn(LICENSE, key) ? LICENSE[key].label : key);
