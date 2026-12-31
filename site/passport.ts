// The Skill Passport: one composed card per skill. Full on the skill page,
// compact on the homepage demo. Missing evidence is written out as missing,
// never as a pass, and a scan is never described as a guarantee of safety.

import type { CatalogSkill } from '../src/catalog/types.ts';
import { html, sitePath, type Markup } from './client/html.js';
import { count, HOSTS, LICENSE, NEEDS, REVIEW, SCAN, VERSION } from './client/words.js';
import { isHeld, isExpired, scanKey } from './model.ts';
import { commitLink, day, refName, sourceOf, word, type Site } from './ui.ts';

const MISSING = html`<span class="unknown">Not recorded</span>`;

/** Installation readiness in plain words, with the one thing to do next. */
export function readiness(skill: CatalogSkill): { label: string; next: string; held: boolean } {
  if (skill.versionState === 'removed-upstream') return { label: 'Removed upstream', next: 'Choose another version or source.', held: true };
  if (skill.attention.length === 0 && skill.scripts.length > 0) return { label: 'Scripts need your approval', next: 'Read the scripts, then set "allowPrivileged": true in dbg-skills.json.', held: true };
  if (isHeld(skill)) return { label: 'Blocked', next: skill.dependency.unresolved.length > 0 ? 'Review the skills it mentions.' : 'See the reasons on the skill page.', held: true };
  return { label: 'Ready to plan', next: 'Run the plan command. It writes only plan.json.', held: false };
}

export function passport(site: Site, skill: CatalogSkill, { compact = false }: { compact?: boolean } = {}): Markup {
  const source = sourceOf(site, skill);
  const ready = readiness(skill);
  const scan = SCAN[scanKey(skill, site.model.catalog)];
  const report = skill.security[0];
  const tested = skill.hosts.filter((host) => host.evidence !== 'untested');
  const open = skill.dependency.unresolved.length;
  const rows: Array<[string, Markup]> = [
    ['Source and commit', html`${source.alias} at ${commitLink(source, skill.revision.commit)}`],
    ['Version', html`${refName(skill.revision)}, ${word(VERSION[skill.versionState])}`],
    ['Installation', html`<strong class="${ready.held ? 'bad' : ''}">${ready.label}.</strong> ${ready.next}`],
    ['Dependencies', html`${word(NEEDS[skill.dependency.status])}${open > 0 ? html` ${count(open, 'open mention')}.` : ''}`],
    ['Security', report
      ? html`${word(scan)} ${report.providerVersion ? html`Scanner ${report.providerVersion}, ` : ''}analyzed ${day(report.analyzedAt)}${isExpired(report.expiresAt, site.model.catalog) ? ', expired' : ''}. A scan is not a guarantee of safety.`
      : html`${word(scan)} A scan is not a guarantee of safety.`],
  ];
  if (!compact) {
    rows.push(
      ['License', skill.license ? word(LICENSE[skill.license.status]) : MISSING],
      ['Hosts tested', tested.length > 0 ? tested.map((host) => HOSTS[host.host]).join(', ') : html`No recorded test. A plugin or a folder is not a test.`],
      ['Review', word(REVIEW[skill.review?.decision ?? 'none'])],
      ['History', count(skill.versions.length, 'recorded version')],
    );
  }
  return html`<section class="passport${compact ? ' passport--compact' : ''}" aria-labelledby="passport-${compact ? 'compact' : 'full'}">
<h2 id="passport-${compact ? 'compact' : 'full'}">Skill Passport</h2>
<dl class="passport-rows">${rows.map(([label, value]) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>
${compact ? '' : html`<p class="hint"><a href="${sitePath(site.base, 'skills', skill.slug)}#provenance">Source, hashes and files</a></p>`}
</section>`;
}
