// The Skill Passport: one card per skill. The verdict comes first, then the
// identity, then one row per check. Missing evidence is shown as not recorded,
// never as a pass, and a scan is never described as a guarantee of safety.
// The compact form is the same object with fewer rows, for the homepage demo.

import type { CatalogSkill } from '../src/catalog/types.ts';
import { html, sitePath, type Markup } from './client/html.js';
import { OVERALL, dependencyLabel } from './client/status.js';
import { HOSTS, LICENSE, NEEDS, REVIEW, SCAN, VERSION } from './client/words.js';
import { isHeld, scanKey } from './model.ts';
import { commitLink, refName, sourceOf, type Site } from './ui.ts';

/** good: a check passed. attention: a person has to look. bad: a real finding or blocker. unknown: nothing was recorded. info: a plain fact. */
export type Tone = 'good' | 'attention' | 'bad' | 'unknown' | 'info' | 'neutral';

const GLYPH: Record<Tone, string> = { good: '✓', attention: '!', bad: '✕', unknown: '–', info: '', neutral: '·' };

interface Check {
  label: string;
  tone: Tone;
  word: string;
  why: string;
  detail?: Markup;
}

export type Overall = keyof typeof OVERALL;

/** The one verdict: No known blocker, Needs review, or Blocked, with the reason and the next step. */
export function readiness(skill: CatalogSkill, scan: ReturnType<typeof scanKey> = 'none'): { key: Overall; label: string; reason: string; next: string; tone: Tone } {
  const verdict = (key: Overall, reason: string, next: string) => ({ key, label: OVERALL[key].label, reason, next, tone: OVERALL[key].tone as Tone });
  if (skill.versionState === 'removed-upstream') {
    return verdict('blocked', 'The newest complete read of the source no longer has this skill.', 'Choose another version or source.');
  }
  if (scan === 'blocked') return verdict('blocked', SCAN.blocked.why, 'Read the findings on the skill page. DBG will not plan this version.');
  if (skill.dependency.status === 'blocked') return verdict('blocked', NEEDS.blocked.why, 'See the reasons on the skill page.');
  if (skill.attention.length === 0 && skill.scripts.length > 0) {
    return verdict('needs-review', 'It ships scripts, and the installer refuses them until a project allows it.', 'Read the scripts, then set "allowPrivileged": true in dbg-skills.json.');
  }
  if (isHeld(skill)) {
    return skill.dependency.unresolved.length > 0
      ? verdict('needs-review', NEEDS['needs-review'].why, 'Review the skills it mentions.')
      : verdict('needs-review', 'Something recorded for this version needs a person.', 'See the reasons on the skill page.');
  }
  return verdict('no-known-blocker', OVERALL['no-known-blocker'].why, 'Run the plan command. It writes only plan.json.');
}

function dependencyCheck(skill: CatalogSkill): Check {
  const state = NEEDS[skill.dependency.status];
  const tone: Tone = skill.dependency.status === 'standalone' ? 'good' : skill.dependency.status === 'blocked' ? 'bad' : 'attention';
  // Named dependencies nobody has checked are a review that is still pending, not a pass.
  const pending = skill.dependency.status !== 'standalone' && skill.dependency.status !== 'blocked' && skill.dependency.unresolved.length > 0;
  return { label: 'Dependencies', tone, word: pending ? 'Dependency review pending' : dependencyLabel(skill.dependency.status, skill.dependency.requires.length), why: pending ? `${state.why} Some named dependencies have not been checked.` : state.why };
}

/** The seven states the Passport keeps apart. Each one says what was and was not checked. */
export const PASSPORT_SCAN = {
  complete: { label: 'Scan complete', why: 'The scan finished and reported findings, none of them blocking. Read them below.' },
  clean: { label: 'No findings under the checks that ran', why: 'The scan finished and reported no findings. That only covers the checks that ran, and it does not make the skill safe.' },
  findings: { label: 'Findings detected', why: 'The scan reported findings that a person has to review, or that block the skill.' },
  incomplete: { label: 'Scan incomplete', why: 'The scan did not finish for every file or every provider, so its result says little.' },
  unavailable: { label: 'Scan unavailable', why: 'The scanner could not run or gave no result for this version.' },
  expired: { label: 'Evidence expired', why: 'The scan result has expired. Scan this version again before you rely on it.' },
  none: { label: 'Not scanned', why: 'Nobody has recorded a security scan of this version. That is neither good nor bad.' },
} as const;

export type PassportScanKey = keyof typeof PASSPORT_SCAN;

/** Maps the listing's scan state to one of the seven Passport states, from the reports of this version only. */
export function passportScan(skill: CatalogSkill, catalog: Parameters<typeof scanKey>[1]): PassportScanKey {
  const key = scanKey(skill, catalog);
  const reports = skill.security;
  const findings = reports.reduce((sum, report) => sum + Object.values(report.counts).reduce((a, b) => a + b, 0), 0);
  if (key === 'expired') return 'expired';
  if (key === 'blocked' || key === 'needs-review') return 'findings';
  if (key === 'failed') return reports.some((report) => report.state === 'unavailable') ? 'unavailable' : 'incomplete';
  if (key === 'partial') return 'incomplete';
  if (key === 'none') return 'none';
  return findings === 0 ? 'clean' : 'complete';
}

/** Findings of this version only: a count by severity and up to five sanitized summaries. Never quoted source text. */
function findingsDetail(skill: CatalogSkill): Markup {
  if (skill.security.length === 0) return html`<p class="hint">No scanner result is recorded for this version.</p>`;
  const rows = skill.security.flatMap((report) => report.findings.map((finding) => ({ provider: report.provider, ...finding })));
  const shown = rows.slice(0, 5);
  return html`${skill.security.map((report) => html`<p class="hint">${report.provider === 'skillspector' ? 'SkillSpector' : 'DBG static checks'} ${report.providerVersion ?? 'version not recorded'}, analyzed ${report.analyzedAt}. Files analyzed: ${report.files.analyzed ?? 'not recorded'} of ${report.files.total}.</p>`)}
${shown.length === 0 ? html`<p class="hint">No findings were reported under the checks that ran.</p>` : html`<ul class="hint">${shown.map((finding) => html`<li><strong>${finding.severity}</strong> ${finding.rule}: ${finding.message}</li>`)}</ul>`}
${rows.length > shown.length ? html`<p class="hint">${rows.length - shown.length} more are on the scan report summary in the catalog.</p>` : ''}`;
}

function securityCheck(site: Site, skill: CatalogSkill): Check {
  const key = passportScan(skill, site.model.catalog);
  const state = PASSPORT_SCAN[key];
  // A finished scan is not a pass: only a clean finished scan and a finished scan get the neutral mark, never the tick.
  const tone: Tone = key === 'complete' || key === 'clean' ? 'neutral' : key === 'findings' ? 'bad' : key === 'none' ? 'unknown' : 'attention';
  return { label: 'Security scan', tone, word: state.label, why: `${state.why} A scan is not a guarantee of safety.`, detail: findingsDetail(skill) };
}

function licenseCheck(skill: CatalogSkill): Check {
  if (!skill.license) return { label: 'License', tone: 'unknown', word: LICENSE['not-recorded'].label, why: LICENSE['not-recorded'].why };
  const state = LICENSE[skill.license.status];
  const tone: Tone = skill.license.status === 'consistent' ? 'good' : 'attention';
  return { label: 'License', tone, word: state.label, why: state.why };
}

function hostsCheck(skill: CatalogSkill): Check {
  const ran = skill.hosts.filter((host) => host.evidence === 'ran').map((host) => HOSTS[host.host]);
  const listed = skill.hosts.filter((host) => host.evidence === 'listed').map((host) => HOSTS[host.host]);
  if (ran.length > 0) return { label: 'Host test', tone: 'good', word: `Ran in ${ran.join(', ')}`, why: 'In a recorded test, the host ran the skill when asked.' };
  if (listed.length > 0) return { label: 'Host test', tone: 'attention', word: `Listed in ${listed.join(', ')}, not run`, why: 'In a recorded test, the host listed the skill. Nobody recorded a run.' };
  return { label: 'Host test', tone: 'unknown', word: 'Not tested', why: 'No test of this version was recorded. A plugin or a folder is not a test.' };
}

function reviewCheck(skill: CatalogSkill): Check {
  const decision = skill.review?.decision ?? 'none';
  const state = REVIEW[decision];
  const tone: Tone = decision === 'approved-standalone' ? 'good' : decision === 'rejected' ? 'bad' : 'unknown';
  return { label: 'Human review', tone, word: state.label, why: state.why };
}

function historyCheck(skill: CatalogSkill): Check {
  const count = skill.versions.length;
  return {
    label: 'History',
    tone: 'info',
    word: `${count} recorded version${count === 1 ? '' : 's'}`,
    why: skill.versionState === 'current' ? 'This is the version the followed source had when it was last checked.' : VERSION[skill.versionState].why,
  };
}

function mark(tone: Tone): Markup {
  return html`<span class="pp-mark pp-mark--${tone}" aria-hidden="true">${GLYPH[tone]}</span>`;
}

function verdictMark(tone: Tone): Markup {
  return html`<span class="pp-mark pp-mark--${tone}" aria-hidden="true">${GLYPH[tone]}</span>`;
}

function checkRow(check: Check): Markup {
  return html`<li class="pp-check pp-check--${check.tone}">
${mark(check.tone)}
<div class="pp-check-body"><p class="pp-check-head"><span class="pp-check-label">${check.label}</span> <strong class="pp-check-word">${check.word}</strong></p>
<details><summary>What this means</summary><p>${check.why}</p>${check.detail ?? ''}</details></div>
</li>`;
}

/** Skills this one requires, and mentions that nobody has reviewed, drawn as a small tree. */
export function dependencyGraph(skill: CatalogSkill): Markup {
  const nodes: Array<{ label: string; tone: Tone; note: string }> = [
    ...skill.dependency.requires.map((required) => ({ label: required.name, tone: 'good' as Tone, note: 'required' })),
    ...skill.dependency.unresolved.map((mention) => ({ label: mention.target, tone: 'attention' as Tone, note: 'named, not checked' })),
  ];
  if (nodes.length === 0) return html`<p class="pp-graph-empty">No other skill is needed or mentioned.</p>`;
  const shown = nodes.slice(0, 8);
  const more = nodes.length - shown.length;
  return html`<ul class="pp-graph" aria-label="Skills this one needs or mentions">
<li class="pp-root"><span class="pp-node pp-node--root">This skill</span>
<ul>${shown.map((node) => html`<li><span class="pp-node pp-node--${node.tone}">${mark(node.tone)} ${node.label} <small>${node.note}</small></span></li>`)}${more > 0 ? html`<li><span class="pp-node pp-node--more">and ${more} more</span></li>` : ''}</ul>
</li>
</ul>`;
}

/** On the skill's own page the reason is named here and the full list is linked, not sent elsewhere. */
function onPageNext(skill: CatalogSkill, ready: { key: Overall; next: string }): Markup {
  if (ready.key === 'no-known-blocker') return html`${ready.next}`;
  const main = skill.dependency.blockers[0]?.message ?? skill.attention[0] ?? ready.next;
  return html`Main reason: ${main} <a href="#overview-title">See every reason in the Overview</a>.`;
}

export function passport(site: Site, skill: CatalogSkill, { compact = false, onSkillPage = false }: { compact?: boolean; onSkillPage?: boolean } = {}): Markup {
  const source = sourceOf(site, skill);
  const scan = scanKey(skill, site.model.catalog);
  const ready = readiness(skill, scan);
  const checks: Check[] = compact
    ? [dependencyCheck(skill), securityCheck(site, skill)]
    : [dependencyCheck(skill), securityCheck(site, skill), licenseCheck(skill), hostsCheck(skill), reviewCheck(skill), historyCheck(skill)];
  const license = skill.license ? LICENSE[skill.license.status].label : LICENSE['not-recorded'].label;
  // Keyed by skill, so several cards can share one page without duplicate ids.
  const id = `passport-${compact ? 'compact' : 'full'}-${skill.slug.replace(/[^a-z0-9]+/gi, '-')}`;
  return html`<section class="passport${compact ? ' passport--compact' : ''}" aria-labelledby="${id}">
<div class="pp-verdict pp-verdict--${ready.tone}">
<p class="pp-verdict-line">${verdictMark(ready.tone)} <strong id="${id}">${ready.label}</strong></p>
<p class="pp-reason">${onSkillPage && ready.key !== 'no-known-blocker' ? 'Every reason is listed under Overview.' : ready.reason}</p>
<p class="pp-next"><span>Next</span> ${onSkillPage ? onPageNext(skill, ready) : ready.next}</p>
</div>
<h2 class="pp-title">Skill Passport</h2>
<dl class="pp-id">
<div><dt>Source</dt><dd>${source.alias}</dd></div>
<div><dt>Version</dt><dd>${refName(skill.revision)}, ${VERSION[skill.versionState].label.toLowerCase()}</dd></div>
<div><dt>Commit</dt><dd>${commitLink(source, skill.revision.commit)} <button type="button" class="copy js-only" data-copy="${skill.revision.commit}">Copy commit</button></dd></div>
${compact ? '' : html`<div><dt>License</dt><dd>${license}</dd></div>`}
</dl>
<ul class="pp-checks">${checks.map(checkRow)}</ul>

${compact ? html`<p class="hint"><a href="${sitePath(site.base, 'skills', skill.slug)}">Full passport and source</a></p>` : html`<p class="hint"><a href="${sitePath(site.base, 'skills', skill.slug)}#provenance">Source, hashes and files</a></p>`}
</section>`;
}
