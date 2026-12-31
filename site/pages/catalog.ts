// Home, explore, topics and the change feed.

import type { CatalogChange, CatalogSkill } from '../../src/catalog/types.ts';
import { html, sitePath, type Markup } from '../client/html.js';
import { facetList, pager, skillRow, sortOptions } from '../client/rows.js';
import { parseState, search } from '../client/search.js';
import { CHANGE, count, HOSTS, LICENSE, needsLabel, SCAN } from '../client/words.js';
import { planCommand, scanKey, skillArgument } from '../model.ts';
import { clip, command, commitLink, crumbs, day, REPO, skillLink, sourceLink, sourceOf, type Page, type Site } from '../ui.ts';

export function searchForm(site: Site, { value = '', big = false } = {}): Markup {
  return html`<form class="search${big ? ' search--big' : ''}" role="search" action="${sitePath(site.base, 'explore')}" method="get">
<label for="q">Search skills</label>
<div class="search-row"><input id="q" name="q" type="search" value="${value}" maxlength="200" autocomplete="off" spellcheck="false" placeholder="debugging, code review"><button type="submit">Search</button></div>
</form>`;
}

/** One skill per publisher, from those with recorded license evidence, in name order. */
function sampleSkills(skills: CatalogSkill[]): CatalogSkill[] {
  const sorted = [...skills].filter((skill) => skill.license?.status === 'consistent').sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const seen = new Set<string>();
  const picked: CatalogSkill[] = [];
  for (const skill of sorted) {
    if (seen.has(skill.source)) continue;
    seen.add(skill.source);
    picked.push(skill);
    if (picked.length === 8) break;
  }
  return picked;
}

export function home(site: Site): Page {
  const { model, base } = site;
  const { catalog } = model;
  const { counts } = catalog;
  const tested = catalog.skills.filter((skill) => skill.hosts.some((host) => host.evidence !== 'untested')).length;
  const licensed = catalog.skills.filter((skill) => skill.license?.status === 'consistent').length;
  const starters = catalog.skills.filter((skill) => skill.review?.decision === 'approved-standalone' && skill.attention.length === 0);
  const recent = catalog.changes.filter((change) => change.at !== null).slice(0, 4);
  const categories = [...model.topics].sort((a, b) => b[1].skills.length - a[1].skills.length || (a[0] < b[0] ? -1 : 1)).slice(0, 10);
  const first = starters[0] ?? catalog.skills.find((skill) => skill.attention.length === 0);
  const plan = first ? planCommand(sourceOf(site, first), first.revision.commit, [skillArgument(first, model)]) : null;
  const coverage: Array<[label: string, n: number]> = [
    ['Source read completely', counts.completeScans], ['License text found', licensed], ['Security scan completed', counts.securityComplete], ['Reviewed by a person', counts.reviewed], ['Tested in a coding agent', tested],
  ];
  return {
    path: '',
    title: 'DBG Skills: see what a skill needs before you install it',
    description: `Search ${count(counts.skills, 'coding-agent skill')} from ${count(counts.sources, 'repository', 'repositories')}. Each is pinned to an exact commit, with its dependencies, license evidence and scan results.`,
    body: html`<section class="hero wide">
<div class="hero-text">
<h1>Know what a skill needs before you install it</h1>
<p class="lead">Search ${site.distinct ? html`${count(site.distinct.listed, 'listing', 'listings')}, which hold ${count(site.distinct.distinct, 'distinct skill')}` : count(counts.skills, 'coding-agent skill')}. Each one is pinned to a commit, with its dependencies, license evidence and scan status.</p>
${searchForm(site, { big: true })}
<p class="hint">Or <a href="${sitePath(base, 'explore')}">browse all ${count(counts.skills, 'skill')}</a>, or <a href="${sitePath(base, 'packs')}">${count(counts.packs, 'pack')}</a>.</p>
</div>
<aside class="hero-packs" aria-labelledby="largest-packs">
<h2 id="largest-packs">Largest packs</h2>
<ol class="plain">${[...catalog.packs].sort((a, b) => b.skills.length - a.skills.length || (a.slug < b.slug ? -1 : 1)).slice(0, 5).map((pack) => html`<li>${sourceLink(site, sourceOf(site, pack))} <span class="quiet">/</span> <a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${pack.name}</bdi></a> <span class="quiet">${count(pack.skills.length, 'skill')}</span></li>`)}</ol>
<p class="hint"><a href="${sitePath(base, 'packs')}">All ${count(counts.packs, 'pack')}</a>, with what each one needs.</p>
</aside>
</section>
<section class="wide section">
<h2>Browse the registry</h2>
<p class="hint">Eight skills, one from each publisher, chosen from those with recorded license evidence and taken in name order. ${count(counts.skills, 'skill')} in all, each pinned to one commit.</p>
<div class="table-wrap"><table class="dense">
<caption class="unseen">Eight skills with their version, license, dependencies and scan result</caption>
<thead><tr><th scope="col">Skill</th><th scope="col">Publisher</th><th scope="col">Version</th><th scope="col">License</th><th scope="col">Dependencies</th><th scope="col">Scan</th></tr></thead>
<tbody>${sampleSkills(catalog.skills).map((skill) => {
    const scan = scanKey(skill, catalog);
    const version = skill.revision.refKind === 'tag' ? skill.revision.ref.replace('refs/tags/', '') : skill.revision.commit.slice(0, 10);
    const license = skill.license ? (skill.license.licenses[0] ?? LICENSE[skill.license.status]?.label ?? skill.license.status) : 'Not recorded';
    return html`<tr><th scope="row">${skillLink(site, skill.id, skill.name)}<span class="path quiet">${skill.path}</span>${skill.attention.length > 0 ? html`<span class="flag">Needs attention</span>` : ''}</th><td>${sourceLink(site, sourceOf(site, skill))}</td><td><code>${version}</code></td><td>${license}</td><td>${needsLabel(skill.dependency.status, skill.dependency.requires.length)}</td><td>${SCAN[scan].label}</td></tr>`;
  })}</tbody>
</table></div>
<p class="hint">What the states mean. <strong>Mentions another skill</strong>: the skill names another skill, and nobody has checked whether it is needed. <strong>None needed</strong>: it runs alone. <strong>Not scanned</strong>: nobody has recorded a security scan of this version.</p>
<p><a href="${sitePath(base, 'explore')}">Browse all ${count(counts.skills, 'skill')}</a></p>
</section>
<section class="wide start">
<div>
<h2>Start with a skill that needs nothing else</h2>
${starters.length === 0 ? html`<p class="quiet">None of the skills has a recorded review and no open question yet.</p>` : html`<ul class="plain starters">${starters.slice(0, 4).map((skill) => html`<li>${skillLink(site, skill.id, skill.name)} <span class="quiet">from ${sourceLink(site, sourceOf(site, skill))}</span></li>`)}</ul>`}
${starters[0] ? html`<p>${clip(starters[0].description ?? '', 170)}</p>` : ''}<p class="hint">Reviewed by the repository owner, who also publishes it, for one exact version. A self-review is not an independent one, and it is not an endorsement.</p>
</div>
<div>
<h2>Install from the command line</h2>
<p><code>dbg-skills</code> shows the plan first, then makes the change only when you apply it. <a href="${sitePath(base, 'docs')}">Get started</a></p>
${command(`git clone ${REPO}\ncd developers_became_god\nnpm install --global .\ndbg-skills init${plan ? `\n${plan}\ndbg-skills apply plan.json` : ''}`, 'Copy commands')}
</div>
</section>
<section class="band"><div class="wide split">
<div>
<h2>Packs</h2>
<p>${count(counts.packs, 'pack')} group skills that their publisher ships together, with what each one needs.</p>
<p><a href="${sitePath(base, 'packs')}">Browse packs</a></p>
<h2>Categories</h2>
<ul class="topics">${categories.map(([name, topic]) => html`<li><a href="${sitePath(base, 'topics', topic.slug)}">${name}</a> <span>${topic.skills.length}</span></li>`)}</ul>
</div>
<div>
${recent.length > 0 ? html`<h2>Recently changed</h2>
${feed(site, recent, { short: true })}` : ''}
<h2>Agents</h2>
<p>Tested means a recorded run of this exact version in the agent. Listed means the skill's format is supported, which is not the same thing.</p>
<ul class="agents">${Object.entries(HOSTS).map(([id, name]) => html`<li><strong>${name}</strong><span>${catalog.skills.filter((skill) => skill.hosts.some((host) => host.host === id && host.evidence !== 'untested')).length === 0 ? 'No recorded test of any skill yet' : html`${catalog.skills.filter((skill) => skill.hosts.some((host) => host.host === id && host.evidence === 'ran')).length} skills run in a recorded test`}</span></li>`)}</ul>
</div>
</div></section>
<section class="wide section">
<div class="split">
<div>
<h2>What the numbers cover</h2>
<p>Out of ${count(counts.skills, 'skill')} in this snapshot, ${count(counts.sources, 'repository', 'repositories')} read. These are counts of what was checked. They are not measures of quality.</p>
<dl class="coverage">${coverage.map(([label, n]) => html`<div><dt>${label}</dt><dd>${n}</dd><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="bar-all" width="100" height="6"/><rect class="bar-part" width="${counts.skills === 0 ? 0 : Math.round((n / counts.skills) * 1000) / 10}" height="6"/></svg></div>`)}</dl>
</div>
<div>
<h2>How DBG checks a skill</h2>
<dl class="explain">
<div><dt>Skill Passport</dt><dd>One document per skill and commit: its files, hashes, license evidence, scripts and open questions.</dd></div>
<div><dt>Pack Doctor</dt><dd>Shows what a pack needs and which of its skills can be taken alone.</dd></div>
<div><dt>Version pinning</dt><dd>Every command names an exact commit, so a later change upstream can't reach your project unnoticed.</dd></div>
<div><dt>Security scanning</dt><dd>Static checks run on your computer. The optional NVIDIA SkillSpector scanner can be added. A clean result is not a guarantee.</dd></div>
</dl>
<p class="hint"><a href="${sitePath(base, 'security')}">How the scans work and what they miss</a></p>
</div>
</div>
</section>
`,
  };
}

export function explore(site: Site): Page {
  const { model, base } = site;
  const state = parseState(new URLSearchParams());
  const result = search(model.rows, state);
  return {
    path: 'explore/',
    section: 'explore',
    title: 'Explore skills',
    description: `Filter ${count(model.rows.length, 'coding-agent skill')} by topic, dependencies, license evidence, scan result, host and source.`,
    scripts: ['explore.js'],
    body: html`<div class="wide explore" data-explore>
<div class="explore-head">
<h1>Explore skills</h1>
${searchForm(site)}
</div>
<noscript><p class="note">Search and filters need JavaScript. Without it, every skill is still listed on the page of its <a href="${sitePath(base, 'sources')}">source</a> and its <a href="${sitePath(base, 'topics')}">topics</a>.</p></noscript>
<details class="filters" data-filters>
<summary>Filters <span data-filter-count></span></summary>
<form data-facets aria-label="Filters">${facetList(result.facets)}</form>
</details>
<section class="results" aria-label="Results">
<h2 class="unseen">Results</h2>
<div class="results-head">
<p data-total role="status">${count(result.total, 'skill')}</p>
<button type="button" class="link js-only" data-reset hidden>Clear search and filters</button>
<label class="sort js-only">Sort by <select data-sort>${sortOptions(state)}</select></label>
</div>
<ul class="skills" data-results>${result.items.map((row) => skillRow(row, base))}</ul>
<div data-message></div>
<nav class="pager" aria-label="Result pages" data-pager>${pager(result, state)}</nav>
</section>
</div>`,
  };
}

export function topics(site: Site): Page {
  const { model, base } = site;
  return {
    path: 'topics/', section: 'topics', title: 'Topics',
    description: 'Coding-agent skills grouped by the words in their name and description.',
    body: html`<div class="wide">
<h1>Topics</h1>
<p class="lead">A skill gets a topic when its name or description uses certain words. That helps with browsing. It says nothing about quality.</p>
<dl class="stat-strip"><div><dt>Topics</dt><dd>${model.topics.size}</dd></div><div><dt>Skills with a topic</dt><dd>${model.catalog.skills.filter((skill) => skill.topics.length > 0).length}</dd></div><div><dt>Skills without one</dt><dd>${model.catalog.skills.filter((skill) => skill.topics.length === 0).length}</dd></div></dl>
<ul class="topic-list">${[...model.topics].map(([name, topic]) => html`<li><a href="${sitePath(base, 'topics', topic.slug)}">${name}</a><span>${count(topic.skills.length, 'skill')}</span></li>`)}</ul>
${noTopic(site)}
</div>`,
  };
}

function noTopic(site: Site): Markup {
  const rest = site.model.catalog.skills.filter((skill) => skill.topics.length === 0);
  return rest.length === 0 ? html`` : html`<h2>Without a topic</h2><ul class="plain">${rest.map((skill) => html`<li>${skillLink(site, skill.id, skill.name)} from ${sourceLink(site, sourceOf(site, skill))}</li>`)}</ul>`;
}

export function topicPages(site: Site): Page[] {
  const { model, base } = site;
  return [...model.topics].map(([name, topic]) => ({
    path: `topics/${topic.slug}/`, section: 'topics', title: `Skills about ${name}`,
    description: `${count(topic.skills.length, 'coding-agent skill')} about ${name}, each pinned to an exact commit.`,
    // Thin pages are of no use in a search engine.
    hidden: topic.skills.length < 3,
    body: html`<div class="wide">
${crumbs([[sitePath(base, 'topics'), 'Topics']], name)}
<h1>Skills about ${name}</h1>
<p>${count(topic.skills.length, 'skill')}. <a href="${sitePath(base, 'explore')}?${new URLSearchParams({ topic: name })}">Filter this list</a></p>
<h2 class="unseen">Skills</h2>
<ul class="skills">${topic.skills.map((skill) => skillRow(rowOf(site, skill.slug), base))}</ul>
</div>`,
  }));
}

export function rowOf(site: Site, slug: string) {
  const row = site.model.rowBySlug.get(slug);
  if (!row) throw new Error(`No index row for ${slug}`);
  return row;
}

export function feed(site: Site, changes: CatalogChange[], { from = true, short = false } = {}): Markup {
  if (changes.length === 0) return html`<p class="quiet">No changes are recorded.</p>`;
  return html`<ol class="feed">${changes.map((change) => {
    const source = site.model.sources.get(change.source);
    const shown = change.skills.slice(0, 8);
    return html`<li><p class="feed-what"><strong>${CHANGE[change.type]}</strong>${from && source ? html` in ${sourceLink(site, source)}` : ''}</p>
<p>${change.message}</p>
${shown.length > 0 ? html`<p class="feed-skills">${shown.map((id, i) => html`${i > 0 ? ', ' : ''}${skillLink(site, id, id.split(/[:/]/).at(-1) ?? id)}`)}${change.skills.length > shown.length ? html` and ${change.skills.length - shown.length} more` : ''}</p>` : ''}
${short && !change.at ? '' : html`<p class="quiet">${change.at ? day(change.at, { age: true }) : 'Time not recorded'}${change.commit && source ? html`, at commit ${commitLink(source, change.commit)}` : ''}</p>`}</li>`;
  })}</ol>`;
}

/** How many recorded changes there are of each kind, from the snapshot. Only kinds that occur are shown. */
function changeCounts(changes: CatalogChange[]): Markup {
  const kinds = new Map<string, number>();
  for (const change of changes) kinds.set(change.type, (kinds.get(change.type) ?? 0) + 1);
  if (kinds.size === 0) return html``;
  return html`<dl class="stat-strip">${[...kinds].map(([type, n]) => html`<div><dt>${CHANGE[type as keyof typeof CHANGE] ?? type}</dt><dd>${n}</dd></div>`)}</dl>`;
}

export function changes(site: Site): Page {
  const { catalog } = site.model;
  return {
    path: 'changes/', section: 'changes', title: 'Changes',
    description: 'New versions, additions, removals, held updates and reviews in the DBG catalog, newest first.',
    body: html`<div class="wide">
<h1>Changes</h1>
<p class="lead">What the catalog recorded, newest first. An update is held back when its place in the history can’t be proven or when it was read only partly.</p>
${changeCounts(catalog.changes)}
${feed(site, catalog.changes)}
</div>`,
  };
}

