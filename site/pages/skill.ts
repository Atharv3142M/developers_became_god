// The page of one skill: what it is, what stops it, how to plan it, and what is
// known and not known about it.

import type { CatalogSecurity, CatalogSkill, CatalogVersion } from '../../src/catalog/types.ts';
import { html, sitePath, type Markup, type Renderable } from '../client/html.js';
import { count, COVERAGE, DECISION, FRESHNESS, HOST_EVIDENCE, HOSTS, LICENSE, NEEDS, PROVIDER_STATE, PROVIDERS, REVIEW, SCAN, SEVERITIES, VERSION } from '../client/words.js';
import { isExpired, isHeld, planCommand, scanKey, skillArgument } from '../model.ts';
import { command, commitLink, crumbs, day, facts, issueLink, list, outside, refName, size, skillLink, sourceLink, sourceOf, stack, table, word, type Page, type Site } from '../ui.ts';
import { feed } from './catalog.ts';

const short = (digest: string | null) => (digest ? html`<code title="${digest}">${digest.replace('sha256:', '').slice(0, 16)}</code>` : null);

export function skillPages(site: Site): Page[] {
  return site.model.catalog.skills.map((skill) => skillPage(site, skill));
}

function skillPage(site: Site, skill: CatalogSkill): Page {
  const { model, base } = site;
  const source = sourceOf(site, skill);
  const pack = skill.pack ? model.packs.get(skill.pack) : undefined;
  const argument = skillArgument(skill, model);
  const plan = planCommand(source, skill.revision.commit, [argument]);
  const inspect = plan === null ? null : `dbg-skills passport ${source.alias} --ref ${skill.revision.commit} --skill ${argument}`;
  const { dependency } = skill;
  const recent = model.catalog.changes.filter((change) => change.skills.includes(skill.id)).slice(0, 5);
  const stopped = isHeld(skill);
  const onlyScripts = stopped && skill.attention.length === 0;
  const scan = SCAN[scanKey(skill, model.catalog)];
  // The mentions have their own table, so they are not said twice.
  const said = new Set(dependency.unresolved.map((edge) => edge.explanation));
  const reasons = skill.attention.filter((reason) => !said.has(reason) && !dependency.unresolved.some((edge) => reason.startsWith(`It mentions ${edge.target},`)));
  const open = dependency.unresolved.length;
  const names = [...new Set(dependency.unresolved.map((edge) => edge.target))];
  return {
    path: `skills/${skill.slug}/`,
    section: 'explore',
    title: `${skill.name} from ${source.alias}`,
    description: `${skill.description ?? 'A coding-agent skill without a description.'} Pinned commit, dependencies, license evidence and scan results.`,
    hidden: skill.versionState === 'removed-upstream',
    body: html`<div class="wide">
${crumbs([[sitePath(base, 'explore'), 'Skills'], [sitePath(base, 'sources', source.slug), source.alias]], skill.name)}
<header class="skill-head">
<h1><bdi>${skill.name}</bdi></h1>
<p class="lead">${skill.description === null ? 'The publisher gave no description.' : html`<bdi>${skill.description}</bdi>`}</p>
<p class="skill-links">${outside(skill.sourceUrl, 'Read the skill on GitHub')} <a href="${sitePath(base, 'compare')}?${new URLSearchParams({ a: skill.slug })}">Compare with another skill</a></p>
</header>
<div class="detail">
<div class="detail-main">
<section class="verdict">
${stack(site, skill)}
<div>
<h2>${skill.versionState === 'removed-upstream' ? 'The publisher removed this skill' : onlyScripts ? 'Your project has to allow scripts first' : stopped ? 'Something stops this skill from being installed alone' : 'Nothing known stops a plan'}</h2>
${open > 0 ? html`<p>It mentions ${names.length <= 3 ? html`${names.map((name, i) => html`${i === 0 ? '' : i === names.length - 1 ? ' and ' : ', '}<bdi>${name}</bdi>`)}` : count(names.length, 'other skill')}, and nobody has recorded whether that is required. DBG refuses to guess, so a plan stays blocked until a reviewed recipe answers it.</p>` : ''}
${reasons.length > 0 ? list(reasons, '') : ''}
${stopped && !onlyScripts ? '' : html`<p>${NEEDS[dependency.status].why} That is not a statement about quality or safety.</p>`}
${skill.scripts.length > 0 ? html`<p>It comes with ${count(skill.scripts.length, 'script')}. A plan stays blocked until you have read ${skill.scripts.length === 1 ? 'it' : 'them'} and set <code>"allowPrivileged": true</code> in your project’s <code>dbg-skills.json</code>.</p>` : ''}
</div>
</section>
<section>
<h2>${stopped ? 'Inspect it' : 'Plan an install'}</h2>
${plan === null || inspect === null ? html`<p>This name has characters that could mean something else to a shell, so no command is shown. Open the skill on GitHub instead.</p>` : stopped
    ? html`<p>This prints everything DBG can find out about the skill. It installs nothing.</p>${command(inspect, 'Copy command')}
<details><summary>Plan it anyway</summary><p>The command below is valid, but it will report the plan as blocked${dependency.recipe ? '' : ' and exit with code 3'}. ${pack ? html`The publisher’s own plugin may be the better choice: see the pack <a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${pack.name}</bdi></a>.` : ''}</p>${command(plan, 'Copy plan command')}</details>`
    : html`<p>This lists every file and writes only <code>plan.json</code>. Nothing in your project changes until you run <code>dbg-skills apply plan.json</code>.</p>${command(plan, 'Copy plan command')}
<details><summary>Inspect it first</summary>${command(inspect, 'Copy inspect command')}</details>`}
${dependency.recipe ? html`<p class="note">This result uses the reviewed recipe <code>${dependency.recipe.id}</code>, reviewed by <bdi>${dependency.recipe.reviewedBy}</bdi>. To get the same plan, add <code>--recipe</code> with that recipe’s file.</p>` : ''}
<p class="hint">Don’t have <code>dbg-skills</code> yet? <a href="${sitePath(base, 'docs')}">Install it from source</a></p>
</section>
<section>
<h2>What it needs</h2>
<h3>Required skills</h3>
${list(dependency.requires.map((edge) => html`${skillLink(site, edge.skill, edge.name)}: ${edge.reason}`), 'None recorded.')}
${open > 0 ? html`<h3>Mentions that nobody has reviewed</h3>
${table(['Skill', 'Where it is mentioned'], dependency.unresolved.map((edge) => [mentioned(site, skill, edge.target), edge.at ? html`${outside(`${source.url}/blob/${skill.revision.commit}/${edge.at.path.split('/').map(encodeURIComponent).join('/')}#L${edge.at.line}`, html`<code>${edge.at.path}</code>, line ${edge.at.line}`)}` : edge.explanation]), 'Mentions that nobody has reviewed')}` : ''}
${dependency.blockers.length > 0 ? html`<h3>Blockers</h3>${list(dependency.blockers.map((blocker) => blocker.message), '')}` : ''}
${dependency.conflicts.length > 0 ? html`<h3>Conflicts with</h3>${list(dependency.conflicts.map((id) => skillLink(site, id, id)), '')}` : ''}
${skill.supportingFiles.length > 0 ? html`<h3>Files from outside its folder</h3>${fileTable(skill.supportingFiles, 'Files from outside its folder')}` : ''}
<h3>Host features</h3>
${skill.capabilities.mentioned.length + skill.capabilities.declared.length === 0 ? html`<p class="quiet">No host feature was recorded.</p>` : facts([
    ['Declared in a recipe', skill.capabilities.declared.join(', ') || 'None'], ['Mentioned in its text', skill.capabilities.mentioned.join(', ') || 'None'],
  ])}
</section>
<section id="security">
<h2>Security scans</h2>
<p>${word(scan)}</p>
${skill.security.map((report) => scanReport(report, isExpired(report.expiresAt, model.catalog)))}
<p class="hint"><a href="${sitePath(base, 'security')}">What the scans cover and what they miss</a></p>
</section>
<section>
<h2>Files</h2>
<p>${count(skill.files.length, 'file')}${skill.files.every((file) => file.size !== null) ? `, ${size(skill.files.reduce((sum, file) => sum + (file.size ?? 0), 0))} in total` : ''}. ${skill.scripts.length > 0 ? html`Scripts: ${skill.scripts.map((path, i) => html`${i > 0 ? ', ' : ''}<code>${below(skill, path)}</code>`)}.` : 'No scripts were found.'}</p>
<details><summary>Show files and hashes</summary>${fileTable(skill.files.map((file) => ({ ...file, path: below(skill, file.path) })), 'Files')}</details>
</section>
<section>
<h2>Versions</h2>
<ol class="versions">${[...skill.versions].reverse().map((version) => versionItem(site, skill, version))}</ol>
</section>
${recent.length > 0 ? html`<section><h2>Recorded changes</h2>${feed(site, recent, { from: false })}</section>` : ''}
</div>
<aside class="detail-side" aria-label="Facts">
${facts([
    ['Source', sourceLink(site, source)],
    ['Pack', pack ? html`<a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${pack.name}</bdi></a>` : 'Not part of a pack'],
    ['Commit', commitLink(source, skill.revision.commit)],
    ['Taken from', html`${refName(skill.revision)}, committed ${day(skill.revision.committedAt)}`],
    ['Version', word(VERSION[skill.versionState])],
    ['Last checked', source.checkedAt ? html`${day(source.checkedAt, { age: true })}. ${FRESHNESS[source.freshness].label}.` : FRESHNESS.unknown.label],
    ['Coverage', html`${word(COVERAGE[skill.revision.coverage])}${skill.revision.gaps.length > 0 ? list(skill.revision.gaps, '') : ''}`],
    ['License', license(skill)],
    ...skill.hosts.map((host): [string, Renderable] => [HOSTS[host.host], html`${word(HOST_EVIDENCE[host.evidence])}${host.tested ? html` Version ${host.tested.version} on ${host.tested.os}, ${day(host.tested.at)}.` : ''}${host.nativePlugin ? ' The publisher ships a plugin for it.' : ''}`]),
    ['Review', skill.review ? html`${word(REVIEW[skill.review.decision])} By <bdi>${skill.review.reviewedBy}</bdi>. <q>${skill.review.notes}</q>` : word(REVIEW.none)],
    ['Topics', skill.topics.length > 0 ? html`${skill.topics.map((name, i) => html`${i > 0 ? ', ' : ''}<a href="${sitePath(base, 'topics', model.topics.get(name)?.slug)}">${name}</a>`)}` : 'None'],
    ['Skill hash', short(skill.digest)],
    ['Hash with everything it needs', short(skill.closureDigest)],
  ])}
<p class="hint"><a href="${issueLink(`Catalog entry: ${skill.slug}`, ['What is wrong, or what should be removed?', '', `Skill: ${skill.slug}`, `Commit: ${skill.revision.commit}`, `Digest: ${skill.digest ?? 'unknown'}`])}" rel="noreferrer">Report a wrong entry, or ask for its removal</a>. For a vulnerability, use the <a href="${sitePath(base, 'security')}#report">private route</a>.</p>
</aside>
</div>
</div>`,
  };
}

const below = (skill: CatalogSkill, path: string) => (skill.path !== '' && path.startsWith(`${skill.path}/`) ? path.slice(skill.path.length + 1) : path);

/** Links a mention when exactly one skill of the same source has that name. */
function mentioned(site: Site, skill: CatalogSkill, target: string): Markup {
  const same = site.model.catalog.skills.filter((item) => item.source === skill.source && item.name === target);
  return same.length === 1 ? skillLink(site, same[0].id, target) : html`<bdi>${target}</bdi>`;
}

function license(skill: CatalogSkill): Markup {
  if (!skill.license) return word(LICENSE['not-recorded']);
  const { licenses, files, status } = skill.license;
  return html`${licenses.length > 0 ? html`${licenses.join(', ')}. ` : ''}${word(LICENSE[status])}${files.length > 0 ? html` Found in ${files.map((path, i) => html`${i > 0 ? ', ' : ''}<code>${path}</code>`)}.` : ''}`;
}

function fileTable(files: Array<{ path: string; size: number | null; sha256: string | null; executable?: boolean }>, label: string): Markup {
  return table(['File', 'Size', 'SHA-256'], files.map((file) => [html`<code>${file.path}</code>${file.executable ? ' (executable)' : ''}`, size(file.size), file.sha256 ? html`<code title="${file.sha256}">${file.sha256.slice(0, 16)}</code>` : 'unknown']), label);
}

function scanReport(report: CatalogSecurity, expired: boolean): Markup {
  const found = SEVERITIES.filter((severity) => report.counts[severity] > 0);
  return html`<article class="report">
<h3>${PROVIDERS[report.provider]}${report.providerVersion ? html` <span class="quiet">version ${report.providerVersion}</span>` : ''}</h3>
${facts([
    ['Result', word(PROVIDER_STATE[report.state])],
    ['Policy', html`${word(DECISION[report.decision], report.decision === 'blocked' ? 'bad' : '')}${report.reasons.length > 0 ? list(report.reasons, '') : ''}`],
    ['Files', `${report.files.analyzed ?? 'Unknown'} of ${report.files.total} analyzed`],
    ['Findings', report.state === 'failed' || report.state === 'unavailable' ? 'No result' : found.length === 0 ? 'None' : found.map((severity) => `${report.counts[severity]} ${severity}`).join(', ')],
    report.suppressed > 0 ? ['Set aside', count(report.suppressed, 'finding')] : null,
    ['Known vulnerabilities', { checked: 'Checked', 'not-checked': 'Not checked', partial: 'Checked in part' }[report.advisories]],
    ['Scanned', html`${day(report.analyzedAt)}${report.expiresAt ? html`, ${expired ? 'expired' : 'expires'} ${day(report.expiresAt)}` : ''}`],
  ])}
${report.findings.length > 0 ? table(['Severity', 'What was seen', 'Where'], report.findings.map((finding) => [html`<span class="sev-${finding.severity}">${finding.severity}</span>`, html`${finding.message} <code>${finding.rule}</code>`, finding.path ? html`<code>${finding.path}</code>${finding.line ? `, line ${finding.line}` : ''}` : 'No file named']), 'Findings') : ''}
</article>`;
}

function versionItem(site: Site, skill: CatalogSkill, version: CatalogVersion): Markup {
  const source = sourceOf(site, skill);
  const parts: Array<[string, string, string[]]> = version.changes ? [
    ['Files', 'added', version.changes.files.added], ['Files', 'changed', version.changes.files.changed], ['Files', 'removed', version.changes.files.removed],
    ['Dependencies', 'added', version.changes.dependencies.added], ['Dependencies', 'removed', version.changes.dependencies.removed],
    ['Host features', 'added', version.changes.capabilities.added], ['Host features', 'removed', version.changes.capabilities.removed],
    ['Scripts', 'added', version.changes.scripts.added], ['Scripts', 'removed', version.changes.scripts.removed],
  ] : [];
  const changed = parts.filter(([, , items]) => items.length > 0);
  return html`<li>
<p><strong>${refName(version.revision)}</strong>${version.current ? ' (shown here)' : ''}, committed ${day(version.revision.committedAt)}, at ${commitLink(source, version.revision.commit)}</p>
${version.changes === null ? html`<p class="quiet">The first version that DBG recorded.</p>` : changed.length === 0 ? html`<p class="quiet">The bytes differ, but no file, dependency or script was listed.</p>` : html`<dl class="diff">${changed.map(([what, how, items]) => html`<div><dt>${what} ${how}</dt><dd>${items.map((item, i) => html`${i > 0 ? ', ' : ''}<code>${below(skill, item)}</code>`)}</dd></div>`)}</dl>`}
<p class="quiet">Skill hash ${short(version.digest)}</p>
</li>`;
}
