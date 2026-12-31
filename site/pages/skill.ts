// The page of one skill: what it is, what stops it, how to plan it, and what is
// known and not known about it. Seven sections, each one a fact group that a
// reader can jump to. Nothing here says a skill is safe or verified.

import type { CatalogSecurity, CatalogSkill, CatalogVersion } from '../../src/catalog/types.ts';
import { html, sitePath, type Markup } from '../client/html.js';
import { count, COVERAGE, DECISION, HOST_EVIDENCE, HOSTS, LICENSE, NEEDS, PROVIDER_STATE, PROVIDERS, REVIEW, SCAN, SEVERITIES, VERSION } from '../client/words.js';
import { isExpired, isHeld, planCommand, scanKey, skillArgument } from '../model.ts';
import { command, commitLink, crumbs, day, facts, issueLink, list, outside, refName, size, skillLink, sourceLink, sourceOf, stack, table, word, type Page, type Site } from '../ui.ts';
import { HOST_IDS, HOSTS as ADAPTERS } from '../../src/project/hosts.ts';
import { passport } from '../passport.ts';
import { feed } from './catalog.ts';

const short = (digest: string | null) => (digest ? html`<code title="${digest}">${digest.replace('sha256:', '').slice(0, 16)}</code>` : null);

/** The sections, in reading order. The jump list at the top uses the same names. */
const SECTIONS = [
  ['overview', 'Overview'], ['installation', 'Installation'], ['dependencies', 'Dependencies'], ['security', 'Security'],
  ['versions', 'Versions'], ['compatibility', 'Compatibility'], ['provenance', 'License and provenance'],
] as const;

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
  const removed = skill.versionState === 'removed-upstream';
  const scan = SCAN[scanKey(skill, model.catalog)];
  // The mentions have their own table, so they are not said twice.
  const said = new Set(dependency.unresolved.map((edge) => edge.explanation));
  const reasons = skill.attention.filter((reason) => !said.has(reason) && !dependency.unresolved.some((edge) => reason.startsWith(`It mentions ${edge.target},`)));
  const open = dependency.unresolved.length;
  const names = [...new Set(dependency.unresolved.map((edge) => edge.target))];
  const usedBy = model.catalog.skills.filter((other) => other.dependency.requires.some((edge) => edge.skill === skill.id));
  const blocked = removed || dependency.status === 'blocked';
  const headline = blocked ? 'Blocked: see the reasons below'
    : onlyScripts ? 'Needs review: scripts need your approval'
      : open > 0 && stopped ? 'Needs review: a mention is not reviewed'
        : stopped ? 'Needs review: see the reasons below'
          : 'No known blocker';
  return {
    path: `skills/${skill.slug}/`,
    section: 'explore',
    title: `${skill.name} from ${source.alias}`,
    description: `${skill.description ?? 'A coding-agent skill without a description.'} Pinned commit, dependencies, license evidence and scan results.`,
    hidden: removed,
    body: html`<div class="wide">
${crumbs([[sitePath(base, 'explore'), 'Skills'], [sitePath(base, 'sources', source.slug), source.alias]], skill.name)}
<header class="skill-head">
<p class="skill-from">From <a href="${sitePath(base, 'sources', source.slug)}"><bdi>${source.alias}</bdi></a> at <code title="${skill.revision.commit}">${skill.revision.commit.slice(0, 10)}</code></p>
<h1><bdi>${skill.name}</bdi></h1>
<p class="skill-version">${refName(skill.revision)}, committed ${day(skill.revision.committedAt)}</p>
${stopped ? html`<p class="skill-blocked" role="status"><strong>${headline}.</strong> ${nextStep(skill, open > 0, onlyScripts, removed)}</p>` : html`<p class="skill-clear"><strong>${headline}.</strong></p>`}
<ul class="skill-status" aria-label="Status of this skill">
<li><a href="#dependencies"><span>Dependencies</span> ${NEEDS[dependency.status].label}</a></li>
<li><a href="#security"><span>Security</span> ${scan.label}</a></li>
<li><a href="#security"><span>Review</span> ${REVIEW[skill.review?.decision ?? 'none'].label}</a></li>
</ul>
<div class="skill-command">
<p>${stopped ? 'Inspect it. This installs nothing:' : 'Plan the install. This writes only plan.json:'}</p>
${plan === null || inspect === null ? html`<p class="note">This name has characters that could mean something else to a shell, so no command is shown. Open the skill on GitHub instead.</p>` : command(stopped ? inspect : plan, stopped ? 'Copy inspect command' : 'Copy plan command')}
</div>
<p class="skill-links">${outside(skill.sourceUrl, 'Read the skill on GitHub')} <a href="${sitePath(base, 'compare')}?${new URLSearchParams({ a: skill.slug })}">Compare with another skill</a></p>
</header>
<nav class="skill-sections" aria-label="Sections of this skill"><ul>${SECTIONS.map(([id, label]) => html`<li><a href="#${id}">${label}</a></li>`)}</ul></nav>
<section class="check-first" aria-labelledby="check-first-title">
<h2 id="check-first-title">What to check first</h2>
<ol class="plain">
<li>${headline}.${stopped ? html` ${nextStep(skill, open > 0, onlyScripts, removed)}` : ''}</li>
<li><a href="#security">Security</a>: ${scan.label}.</li>
<li><a href="#versions">Versions</a>: ${VERSION[skill.versionState].label}.</li>
</ol>
</section>
<div class="detail">
<div class="detail-main">
<section id="overview" aria-labelledby="overview-title">
<h2 id="overview-title">Overview</h2>
<p class="skill-about">${skill.description === null ? 'The publisher gave no description.' : html`<bdi>${skill.description}</bdi>`}</p>
<div class="verdict">
${stack(site, skill)}
<div>
<h3>${headline}</h3>
${open > 0 ? html`<p>It mentions ${names.length <= 3 ? html`${names.map((name, i) => html`${i === 0 ? '' : i === names.length - 1 ? ' and ' : ', '}<bdi>${name}</bdi>`)}` : count(names.length, 'other skill')}, and nobody has recorded whether that is required. DBG refuses to guess, so a plan stays blocked until a reviewed recipe answers it.</p>` : ''}
${reasons.length > 0 ? groupedLines(reasons) : ''}
${stopped && !onlyScripts ? '' : html`<p>${NEEDS[dependency.status].why} That is not a statement about quality or safety.</p>`}
${skill.scripts.length > 0 ? html`<p>It comes with ${count(skill.scripts.length, 'script')}. A plan stays blocked until you have read ${skill.scripts.length === 1 ? 'it' : 'them'} and set <code>"allowPrivileged": true</code> in your project’s <code>dbg-skills.json</code>.</p>` : ''}
<p>Security: ${scan.label.toLowerCase()}. <a href="#security">See the security results</a>.</p>
</div>
</div>
</section>
<section id="installation" aria-labelledby="installation-title">
<h2 id="installation-title">Installation</h2>
${plan === null || inspect === null ? html`<p>This name has characters that could mean something else to a shell, so no command is shown. Open the skill on GitHub instead.</p>` : stopped
    ? html`<p>This prints everything DBG can find out about the skill. It installs nothing. Copy the inspect command at the top of this page.</p>
<p>Next: review the mentions under Dependencies. A plan can be made once each one is decided. ${pack ? html`The publisher’s own plugin may be the better choice: see the pack <a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${pack.name}</bdi></a>.` : ''}</p>`
    : html`<p>The plan command at the top of this page lists every file and writes only <code>plan.json</code>. Nothing in your project changes until you run <code>dbg-skills apply plan.json</code>.</p>
<details><summary>Inspect it first</summary>${command(inspect, 'Copy inspect command')}</details>`}
${dependency.recipe ? html`<p class="note">This result uses the reviewed recipe <code>${dependency.recipe.id}</code>, reviewed by <bdi>${dependency.recipe.reviewedBy}</bdi>. To get the same plan, add <code>--recipe</code> with that recipe’s file.</p>` : ''}
<h3>Where each host gets it</h3>
<p>The plan command is the same for every host. Your project’s <code>dbg-skills.json</code> chooses the hosts, and <code>dbg-skills init --host</code> sets them to <code>claude-code</code>, <code>codex</code> or both. Each host has its own folder and its own way to call a skill.</p>
<details><summary>Host folders and calls</summary>${table(['Host', 'Folder the install writes to', 'How to call it', 'Tested for this version'], HOST_IDS.map((id) => {
    const host = ADAPTERS[id];
    const evidence = skill.hosts.find((item) => item.host === id);
    return [host.label, html`<code>${host.skillsDir}/${skill.name}/</code>`, html`<code>${host.invoke(skill.name)}</code>`, evidence ? word(HOST_EVIDENCE[evidence.evidence]) : 'Not recorded'];
  }), 'Install folders and calls per host')}</details>
<h3>Files an install would write</h3>
<p>Taken from the recorded file list of this version. The plan command is the authority: it lists the exact files for your project and writes nothing until you apply it. Files outside this skill’s folder are placed by the plan, so they are not listed here.</p>
${HOST_IDS.map((id) => {
    const host = ADAPTERS[id];
    const inside = skill.files.map((file) => below(skill, file.path));
    return html`<details><summary>${host.label}: ${count(inside.length, 'file')} in <code>${host.skillsDir}/${skill.name}/</code></summary>${list(inside.map((path) => html`<code>${host.skillsDir}/${skill.name}/${path}</code>`), 'No files were recorded.')}</details>`;
  })}
<p class="hint">Every command is pinned to commit <code>${skill.revision.commit.slice(0, 10)}</code>. Don’t have <code>dbg-skills</code> yet? <a href="${sitePath(base, 'docs')}">Install it from source</a></p>
</section>
<section id="dependencies" aria-labelledby="dependencies-title">
<h2 id="dependencies-title">Dependencies</h2>
<p>${word(NEEDS[dependency.status])}</p>
<h3>Requires</h3>
${requiresTree(site, skill)}
<h3>Required by</h3>
${list(usedBy.map((other) => html`${skillLink(site, other.id, other.name)}`), 'No other skill in this snapshot requires it.')}
${open > 0 ? html`<p class="note">What to do: open each mention below and decide whether that skill is required. Until a reviewed recipe records the answer, DBG keeps this plan blocked.</p>
<h3>Mentions that nobody has reviewed</h3>
${table(['Skill', 'Where it is mentioned'], dependency.unresolved.map((edge) => [mentioned(site, skill, edge.target), edge.at ? html`${outside(`${source.url}/blob/${skill.revision.commit}/${edge.at.path.split('/').map(encodeURIComponent).join('/')}#L${edge.at.line}`, html`<code>${edge.at.path}</code>, line ${edge.at.line}`)}` : edge.explanation]), 'Mentions that nobody has reviewed')}` : ''}
${dependency.blockers.length > 0 ? html`<h3>Blockers</h3>${blockerList(dependency.blockers)}` : ''}
${dependency.conflicts.length > 0 ? html`<h3>Conflicts with</h3>${list(dependency.conflicts.map((id) => skillLink(site, id, id)), '')}` : ''}
${skill.supportingFiles.length > 0 ? html`<details><summary>Files from outside its folder: ${skill.supportingFiles.slice(0, 3).map((file) => html`<code>${file.path}</code>`)}${skill.supportingFiles.length > 3 ? ` and ${skill.supportingFiles.length - 3} more` : ''}</summary>${fileTable(skill.supportingFiles, 'Files from outside its folder')}</details>` : ''}
</section>
<section id="security" aria-labelledby="security-title">
<h2 id="security-title">Security</h2>
<p>${word(scan)}</p>
${facts([
    ['Skill hash', short(skill.digest) ?? 'Not recorded'],
    ['Hash with everything it needs', short(skill.closureDigest) ?? 'Not recorded'],
    ['Review', skill.review ? html`${word(REVIEW[skill.review.decision])} By <bdi>${skill.review.reviewedBy}</bdi>. <q>${skill.review.notes}</q>` : word(REVIEW.none)],
    ['Upstream', removed ? word(VERSION['removed-upstream']) : word(VERSION[skill.versionState])],
  ])}
<p class="quiet">A scan covers only the bytes with these hashes. A new version starts without one.</p>
${skill.security.length === 0 ? html`<p class="note">Nobody has run a security scan of this version. That is neither good nor bad.</p>` : skill.security.map((report) => scanReport(report, isExpired(report.expiresAt, model.catalog)))}
<h3>What these results do not tell you</h3>
<ul class="plain">
<li>Scanners read text and point at lines worth a look. They do not run the skill or its scripts, so they cannot show what it does in practice.</li>
<li>No findings is not proof that a skill is safe. A scanner can miss what it was not written to find.</li>
<li>Anything listed as not analyzed was not checked, and is not counted in the findings.</li>
<li>Scripts and mentions of other skills are listed in their own sections above, because a scan result does not cover what they do.</li>
</ul>
<p class="hint"><a href="${sitePath(base, 'security')}">What the scans cover and what they miss</a></p>
</section>
<section id="versions" aria-labelledby="versions-title">
<h2 id="versions-title">Versions</h2>
<p>${count(skill.versions.length, 'recorded version')}. Each entry lists what changed from the one before it. Changes to files, dependencies, host features and scripts are shown as they were recorded.</p>
${sinceFirst(skill)}
<ol class="versions">${[...skill.versions].reverse().map((version) => versionItem(site, skill, version))}</ol>
${recent.length > 0 ? html`<h3>Recorded changes</h3>${feed(site, recent, { from: false })}` : ''}
</section>
<section id="compatibility" aria-labelledby="compatibility-title">
<h2 id="compatibility-title">Compatibility</h2>
<p>A host is listed as tested only when a recorded run of this version exists. A native plugin from the publisher is not a test.</p>
${table(['Host', 'Evidence', 'Tested', 'Publisher ships a plugin'], skill.hosts.map((host) => [
    HOSTS[host.host],
    word(HOST_EVIDENCE[host.evidence]),
    host.tested ? html`${host.tested.version} on ${host.tested.os}, ${day(host.tested.at)}` : 'Not tested',
    host.nativePlugin ? 'Yes' : 'No',
  ]), 'Host compatibility')}
<h3>Host features</h3>
${skill.capabilities.mentioned.length + skill.capabilities.declared.length === 0 ? html`<p class="quiet">No host feature was recorded.</p>` : facts([
    ['Declared in a recipe', skill.capabilities.declared.join(', ') || 'None'], ['Mentioned in its text', skill.capabilities.mentioned.join(', ') || 'None'],
  ])}
</section>
<section id="provenance" aria-labelledby="provenance-title">
<h2 id="provenance-title">License and provenance</h2>
${facts([
    ['Publisher', sourceLink(site, source)],
    ['Source commit', commitLink(source, skill.revision.commit)],
    ['Taken from', html`${refName(skill.revision)}, committed ${day(skill.revision.committedAt)}`],
    ['Last checked', source.checkedAt ? html`${day(source.checkedAt, { age: 'check' })}. The age is worked out in your browser, so it is current.` : 'Not recorded'],
    ['Coverage', html`${word(COVERAGE[skill.revision.coverage])}${skill.revision.gaps.length > 0 ? list(skill.revision.gaps, '') : ''}`],
    ['License', license(skill)],
    ['Pack', pack ? html`<a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${pack.name}</bdi></a>` : 'Not part of a pack'],
    ['Topics', skill.topics.length > 0 ? html`${skill.topics.map((name, i) => html`${i > 0 ? ', ' : ''}<a href="${sitePath(base, 'topics', model.topics.get(name)?.slug)}">${name}</a>`)}` : 'None'],
  ])}
<h3>Files</h3>
<p>${count(skill.files.length, 'file')}${skill.files.every((file) => file.size !== null) ? `, ${size(skill.files.reduce((sum, file) => sum + (file.size ?? 0), 0))} in total` : ''}. ${skill.scripts.length > 0 ? count(skill.scripts.length, 'script') : 'No scripts were found.'}</p>
${skill.scripts.length > 0 ? html`<details><summary>Show the ${count(skill.scripts.length, 'script')}</summary><ul class="plain">${skill.scripts.map((path) => html`<li><code>${below(skill, path)}</code></li>`)}</ul></details>` : ''}
<details><summary>Show files and hashes</summary>${fileTable(skill.files.map((file) => ({ ...file, path: below(skill, file.path) })), 'Files')}</details>
<p class="hint"><a href="${issueLink(`Catalog entry: ${skill.slug}`, ['What is wrong, or what should be removed?', '', `Skill: ${skill.slug}`, `Commit: ${skill.revision.commit}`, `Digest: ${skill.digest ?? 'unknown'}`])}" rel="noreferrer">Report a wrong entry, or ask for its removal</a>. For a vulnerability, use the <a href="${sitePath(base, 'security')}#report">private route</a>.</p>
</section>
</div>
<aside class="detail-side" aria-label="Skill Passport">
${passport(site, skill, { onSkillPage: true })}
</aside>
</div>
</div>`,
  };
}

/** Nested list of what a skill requires, down to four levels. Each skill is expanded once, so a cycle is shown and not followed. */
function requiresTree(site: Site, root: CatalogSkill): Markup {
  if (root.dependency.requires.length === 0) return html`<p class="quiet">No other skill is required.</p>`;
  const seen = new Set<string>([root.id]);
  const branch = (skill: CatalogSkill, depth: number): Markup => html`<ul class="plain">${skill.dependency.requires.map((edge) => {
    const again = seen.has(edge.skill);
    seen.add(edge.skill);
    const next = site.model.skills.get(edge.skill);
    const deeper = !again && next !== undefined && depth < 4 && next.dependency.requires.length > 0;
    return html`<li>${skillLink(site, edge.skill, edge.name)}: ${edge.reason}${again ? html` <span class="quiet">(listed above)</span>` : ''}${deeper ? branch(next, depth + 1) : ''}</li>`;
  })}</ul>`;
  return branch(root, 1);
}

type Net = Map<string, 'added' | 'removed' | 'changed'>;

/** Adds one recorded step to the net change of a list: a file that comes and goes between two versions is not a change. */
function step(net: Net, added: string[], removed: string[], changed: string[] = []): void {
  for (const path of added) {
    const prior = net.get(path);
    if (prior === undefined) net.set(path, 'added');
    else net.set(path, 'changed');
  }
  for (const path of removed) {
    const prior = net.get(path);
    if (prior === 'added') net.delete(path);
    else net.set(path, 'removed');
  }
  for (const path of changed) if (net.get(path) !== 'added') net.set(path, 'changed');
}

/** The net change between two recorded versions, from the steps after the first one up to the second. */
function netBetween(skill: CatalogSkill, from: number, to: number): Array<[string, string[], string[], string[]]> {
  const files: Net = new Map();
  const dependencies: Net = new Map();
  const capabilities: Net = new Map();
  const scripts: Net = new Map();
  for (const version of skill.versions.slice(from + 1, to + 1)) {
    const change = version.changes;
    if (change === null) continue;
    step(files, change.files.added, change.files.removed, change.files.changed);
    step(dependencies, change.dependencies.added, change.dependencies.removed);
    step(capabilities, change.capabilities.added, change.capabilities.removed);
    step(scripts, change.scripts.added, change.scripts.removed);
  }
  const groups: Array<[string, Net]> = [['Files', files], ['Dependencies', dependencies], ['Host features', capabilities], ['Scripts', scripts]];
  return groups.map(([name, net]) => {
    const parts = (kind: string) => [...net].filter(([, how]) => how === kind).map(([path]) => path).sort();
    return [name, parts('added'), parts('changed'), parts('removed')] as [string, string[], string[], string[]];
  }).filter(([, a, c, r]) => a.length + c.length + r.length > 0);
}

const MAX_PAIRS = 15;

/** Every pair of recorded versions, each one netted, so that a reader can pick both ends. Capped on very long histories. */
function sinceFirst(skill: CatalogSkill): Markup {
  const n = skill.versions.length;
  if (n < 2) return html`<p class="quiet">Only one version is recorded, so there is nothing to compare yet.</p>`;
  const pairs: Array<[number, number]> = [];
  for (let to = 1; to < n; to += 1) for (let from = 0; from < to; from += 1) pairs.push([from, to]);
  const shown = pairs.slice(0, MAX_PAIRS);
  const name = (index: number) => refName(skill.versions[index].revision);
  return html`<h3>Compare two versions</h3>
<p class="quiet">Each comparison combines the recorded steps between the two versions. A file that was added and later removed does not appear.${pairs.length > MAX_PAIRS ? html` Showing the first ${MAX_PAIRS} of ${pairs.length} pairs; the recorded steps are listed under each version.` : ''}</p>
${shown.map(([from, to]) => {
    const rows = netBetween(skill, from, to);
    return html`<details><summary>${name(from)} to ${name(to)}</summary>${rows.length === 0 ? html`<p class="quiet">Nothing was added, changed or removed in files, dependencies, host features or scripts. The bytes may still differ.</p>` : html`<dl class="diff">${rows.map(([group, added, changed, removed]) => html`<div><dt>${group}</dt><dd>${[...added.map((path) => html`added <code>${below(skill, path)}</code>`), ...changed.map((path) => html`changed <code>${below(skill, path)}</code>`), ...removed.map((path) => html`removed <code>${below(skill, path)}</code>`)].map((item, i) => html`${i > 0 ? '; ' : ''}${item}`)}</dd></div>`)}</dl>`}</details>`;
  })}`;
}

/** The one thing to do next, for a skill that a plan can't install as it is. */
function nextStep(skill: CatalogSkill, mentions: boolean, scripts: boolean, removed: boolean): string {
  if (removed) return 'Choose another version or source, because this one no longer lists the skill.';
  if (scripts) return 'Read the scripts, then set "allowPrivileged": true in your project’s dbg-skills.json.';
  if (mentions) return 'Review the skills it mentions. A reviewed recipe records whether any is required.';
  if (skill.dependency.blockers.length > 0) return 'Fix the blockers listed under Dependencies.';
  return 'See the reasons under Overview.';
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

/** Lines that say the same thing about different files are counted on one line, and the originals open on demand. */
function groupedLines(lines: string[]): Markup {
  const groups = new Map<string, string[]>();
  for (const line of lines) {
    const key = line.replace(/Link target \S+/g, 'Link target …');
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  return html`<ul class="plain">${[...groups].map(([key, members]) => members.length === 1
    ? html`<li>${members[0]}</li>`
    : html`<li><details><summary>${count(members.length, 'line')}: ${key}</summary><ul class="plain">${members.map((line) => html`<li>${line}</li>`)}</ul></details></li>`)}</ul>`;
}

/** Blockers with the same code are counted on one line, and their messages open on demand. */
function blockerList(blockers: Array<{ code: string; message: string }>): Markup {
  const groups = new Map<string, string[]>();
  for (const blocker of blockers) groups.set(blocker.code, [...(groups.get(blocker.code) ?? []), blocker.message]);
  return html`<ul class="plain">${[...groups].map(([code, messages]) => messages.length === 1
    ? html`<li>${messages[0]}</li>`
    : html`<li><details><summary>${count(messages.length, 'blocker')} of one kind (${code})</summary><ul class="plain">${messages.map((message) => html`<li>${message}</li>`)}</ul></details></li>`)}</ul>`;
}

function fileTable(files: Array<{ path: string; size: number | null; sha256: string | null; executable?: boolean }>, label: string): Markup {
  return table(['File', 'Size', 'SHA-256'], files.map((file) => [html`<code>${file.path}</code>${file.executable ? ' (executable)' : ''}`, size(file.size), file.sha256 ? html`<code title="${file.sha256}">${file.sha256.slice(0, 16)}</code>` : 'unknown']), label);
}

/** One scanner's report. Names the scanner and version, what it covered, and when. Never an excerpt of a file. */
function scanReport(report: CatalogSecurity, expired: boolean): Markup {
  const found = SEVERITIES.filter((severity) => report.counts[severity] > 0);
  const analyzed = report.files.analyzed;
  const scope = analyzed === null ? 'Not recorded' : analyzed === report.files.total ? `All ${report.files.total} files` : `${analyzed} of ${report.files.total} files`;
  return html`<article class="report">
<h3>${PROVIDERS[report.provider]}</h3>
${facts([
    ['Scanner version', report.providerVersion ?? 'Not recorded'],
    ['Result', word(PROVIDER_STATE[report.state])],
    ['Policy', html`${word(DECISION[report.decision], report.decision === 'blocked' ? 'bad' : '')}${report.reasons.length > 0 ? list(report.reasons, '') : ''}`],
    ['Analysis scope', scope],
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
