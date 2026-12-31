// Home, explore, topics and the change feed.

import type { CatalogChange } from '../../src/catalog/types.ts';
import { html, sitePath, type Markup } from '../client/html.js';
import { facetList, pager, skillRow, sortOptions } from '../client/rows.js';
import { parseState, search } from '../client/search.js';
import { CHANGE, count, HOSTS } from '../client/words.js';
import { planCommand, skillArgument } from '../model.ts';
import { command, commitLink, crumbs, day, REPO, skillLink, sourceLink, sourceOf, stack, type Page, type Site } from '../ui.ts';

export function searchForm(site: Site, { value = '', big = false } = {}): Markup {
  return html`<form class="search${big ? ' search--big' : ''}" role="search" action="${sitePath(site.base, 'explore')}" method="get">
<label for="q">Search skills</label>
<div class="search-row"><input id="q" name="q" type="search" value="${value}" maxlength="200" autocomplete="off" spellcheck="false" placeholder="debugging, code review, planning"><button type="submit">Search</button></div>
</form>`;
}

/** A skill that shows the point of the site: it stands on something that nobody has explained. */
function example(site: Site) {
  const { skills } = site.model.catalog;
  const fits = skills.filter((skill) => skill.versionState === 'current' && skill.description !== null && skill.dependency.requires.length + skill.dependency.unresolved.length === 2);
  return fits.find((skill) => skill.name === 'systematic-debugging') ?? fits[0] ?? skills.find((skill) => skill.versionState === 'current') ?? skills[0];
}

export function home(site: Site): Page {
  const { model, base } = site;
  const { catalog } = model;
  const { counts } = catalog;
  const shown = example(site);
  const open = shown ? shown.dependency.unresolved.length : 0;
  const required = shown ? shown.dependency.requires.length : 0;
  const licensed = catalog.skills.filter((skill) => skill.license?.status === 'consistent').length;
  const tested = catalog.skills.filter((skill) => skill.hosts.some((host) => host.evidence !== 'untested')).length;
  const evidence: Array<[label: string, n: number]> = [
    ['Source read completely', counts.completeScans], ['License text found', licensed], ['Security scan completed', counts.securityComplete], ['Reviewed by a person', counts.reviewed], ['Tested in a coding agent', tested],
  ];
  const topics = [...model.topics].sort((a, b) => b[1].skills.length - a[1].skills.length || (a[0] < b[0] ? -1 : 1)).slice(0, 14);
  const own = catalog.skills.find((skill) => skill.review?.decision === 'approved-standalone' && skill.attention.length === 0);
  const plan = own ? planCommand(sourceOf(site, own), own.revision.commit, [skillArgument(own, model)]) : null;
  return {
    path: '',
    title: 'DBG Skills: see what a skill needs before you install it',
    description: `Search ${count(counts.skills, 'coding-agent skill')} from ${count(counts.sources, 'repository', 'repositories')}. Each is pinned to an exact commit, with its dependencies, license evidence and scan results.`,
    body: html`<section class="hero wide">
<div class="hero-text">
<h1>See what a skill needs before you install it</h1>
<p class="lead">Skills for coding agents often lean on other skills, scripts and files. DBG reads each one at an exact commit and shows what it found, and what nobody has checked yet.</p>
${searchForm(site, { big: true })}
<p class="hint">Or <a href="${sitePath(base, 'explore')}">look through all ${count(counts.skills, 'skill')}</a> from ${count(counts.sources, 'repository', 'repositories')}.</p>
</div>
${shown ? html`<figure class="hero-figure">
${stack(site, shown, { link: true })}
<figcaption>${open > 0
    ? html`<bdi>${shown.name}</bdi> mentions ${count(open, 'other skill')} from the same repository. Nobody has recorded whether it works without ${open === 1 ? 'it' : 'them'}, so DBG won’t plan it alone.`
    : required > 0 ? html`<bdi>${shown.name}</bdi> needs ${count(required, 'other skill')} from the same commit. A plan brings all of them.` : html`<bdi>${shown.name}</bdi> stands alone: no other skill is required.`}</figcaption>
</figure>` : ''}
</section>
<section class="band"><div class="wide split">
<div>
<h2>Browse by topic</h2>
<ul class="topics">${topics.map(([name, topic]) => html`<li><a href="${sitePath(base, 'topics', topic.slug)}">${name}</a> <span>${topic.skills.length}</span></li>`)}</ul>
<p><a href="${sitePath(base, 'topics')}">All topics</a></p>
<h3>Skills whose publisher ships a plugin</h3>
<ul class="topics">${Object.entries(HOSTS).map(([id, name]) => html`<li><a href="${sitePath(base, 'explore')}?host=${id}:native">${name}</a> <span>${catalog.skills.filter((skill) => skill.hosts.some((host) => host.host === id && host.nativePlugin)).length}</span></li>`)}</ul>
</div>
<div>
<h2>How much is known so far</h2>
<p>Out of ${count(counts.skills, 'skill')} in this snapshot:</p>
<dl class="coverage">${evidence.map(([label, n]) => html`<div><dt>${label}</dt><dd>${n}</dd><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="bar-all" width="100" height="6"/><rect class="bar-part" width="${counts.skills === 0 ? 0 : Math.round((n / counts.skills) * 1000) / 10}" height="6"/></svg></div>`)}</dl>
<p class="hint">None of these means that a skill is safe. <a href="${sitePath(base, 'security')}">How checks work</a></p>
</div>
</div></section>
<section class="wide split">
<div>
<h2>Latest changes</h2>
${feed(site, catalog.changes.slice(0, 5), { short: true })}
<p><a href="${sitePath(base, 'changes')}">All recorded changes</a></p>
</div>
<div>
<h2>Install from your terminal</h2>
<p>The website only shows information. The <code>dbg-skills</code> command makes the change, after you have seen the plan. It is not on npm, so install it from a clone. You need Node.js 22.18 or later.</p>
${command(`git clone ${REPO}\ncd developers_became_god\nnpm install --global .`, 'Copy install commands')}
${plan ? html`<p>Then, in your own project:</p>
${command(`dbg-skills init\n${plan}\ndbg-skills apply plan.json`, 'Copy project commands')}` : ''}
<p><code>plan</code> lists every file and writes only the plan. <code>dbg-skills revert</code> undoes the last change. <a href="${sitePath(base, 'docs')}">Read the quickstart</a></p>
</div>
</section>`,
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

export function changes(site: Site): Page {
  const { catalog } = site.model;
  return {
    path: 'changes/', section: 'changes', title: 'Changes',
    description: 'New versions, additions, removals, held updates and reviews in the DBG catalog, newest first.',
    body: html`<div class="wide">
<h1>Changes</h1>
<p class="lead">What the catalog recorded, newest first. An update is held back when its place in the history can’t be proven or when it was read only partly.</p>
${feed(site, catalog.changes)}
</div>`,
  };
}

