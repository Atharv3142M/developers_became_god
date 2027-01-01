// Home, explore, topics and the change feed.

import type { Catalog, CatalogChange, CatalogPack, CatalogSkill } from '../../src/catalog/types.ts';
import { html, sitePath, type Markup } from '../client/html.js';
import { facetList, pager, skillRow, sortOptions } from '../client/rows.js';
import { parseState, search } from '../client/search.js';
import { CHANGE, count } from '../client/words.js';
import { passport, readiness } from '../passport.ts';
import { distinctIn, planCommand, scanKey, skillArgument } from '../model.ts';
import { command, commitLink, crumbs, day, REPO, skillLink, sourceLink, sourceOf, type Page, type Site } from '../ui.ts';

export function searchForm(site: Site, { value = '', big = false } = {}): Markup {
  return html`<form class="search${big ? ' search--big' : ''}" role="search" action="${sitePath(site.base, 'explore')}" method="get">
<label for="q">Search skills</label>
<div class="search-row"><input id="q" name="q" type="search" value="${value}" maxlength="200" autocomplete="off" spellcheck="false" placeholder="debugging, code review"><button type="submit">Search</button></div>
</form>`;
}

/** Links to the topics, separated by commas. */
function topicChips(site: Site, pairs: Array<[string, { slug: string }]>): Markup {
  return html`${pairs.map(([name, topic], i) => html`${i > 0 ? ', ' : ''}<a href="${sitePath(site.base, 'topics', topic.slug)}">${name}</a>`)}`;
}

/** Real skills' Skill Passports, one per tab. The first is shown without JavaScript, and switching uses radio buttons. */
function passportDemos(site: Site, skills: CatalogSkill[]): Markup {
  const { catalog } = site.model;
  const labels = skills.map((skill) => readiness(skill, scanKey(skill, catalog)).label);
  return html`<aside class="home-demo" aria-label="Skill Passport examples">
<p class="hint">Real skills from the snapshot. Pick one to see its state.</p>
${skills.map((skill, i) => html`<input class="pick" type="radio" name="passport-demo" id="pick-${i}"${i === 0 ? ' checked' : ''}><label class="pick-label" for="pick-${i}">${labels[i] ?? skill.name}</label>`)}
<div class="passport-panels">${skills.map((skill, i) => passportPanel(site, skill, i))}</div>
</aside>`;
}

function passportPanel(site: Site, skill: CatalogSkill, i: number): Markup {
  const source = sourceOf(site, skill);
  return html`<div class="passport-panel" id="demo-${i}"><p class="home-demo-skill"><a href="${sitePath(site.base, 'skills', skill.slug)}"><bdi>${skill.name}</bdi></a> <span class="quiet">from ${sourceLink(site, source)}</span></p>${passport(site, skill, { compact: true })}</div>`;
}

/** What a pack needs from outside itself, worked out from its members' recorded dependencies. */
function packNeeds(catalog: Catalog, pack: CatalogPack): string {
  const members = new Set(pack.skills);
  const byId = new Map(catalog.skills.map((skill) => [skill.id, skill] as const));
  const outside = new Set<string>();
  let open = 0;
  for (const id of pack.skills) {
    const skill = byId.get(id);
    if (!skill) continue;
    for (const edge of skill.dependency.requires) if (!members.has(edge.skill)) outside.add(edge.skill);
    open += skill.dependency.unresolved.length;
  }
  if (outside.size === 0 && open === 0) return 'no known needs outside the pack';
  const needs = outside.size > 0 ? `needs ${count(outside.size, 'skill')} outside the pack` : 'no known needs outside the pack';
  return open > 0 ? `${needs}, ${count(open, 'mention')} not reviewed` : needs;
}

export function home(site: Site): Page {
  const { model, base } = site;
  const { catalog } = model;
  const { counts } = catalog;
  const distinct = site.distinct;
  const reliesOn = (skill: CatalogSkill) => skill.dependency.requires.length + skill.dependency.unresolved.length > 0;
  const pick = (test: (skill: CatalogSkill) => boolean) => catalog.skills.find(test) ?? null;
  const demos = [
    pick((skill) => skill.name === 'systematic-debugging' && reliesOn(skill)) ?? pick(reliesOn),
    pick((skill) => !reliesOn(skill) && skill.attention.length === 0 && skill.license?.status === 'consistent'),
    pick((skill) => readiness(skill, scanKey(skill, catalog)).key === 'blocked') ?? pick((skill) => skill.attention.length > 0),
  ].filter((skill, i, all): skill is CatalogSkill => skill !== null && all.findIndex((other) => other?.id === skill.id) === i);
  const starters = catalog.skills.filter((skill) => skill.review?.decision === 'approved-standalone' && skill.attention.length === 0);
  const categories = [...model.topics].sort((a, b) => b[1].skills.length - a[1].skills.length || (a[0] < b[0] ? -1 : 1)).slice(0, 10);
  const first = starters[0] ?? catalog.skills.find((skill) => skill.attention.length === 0);
  const plan = first ? planCommand(sourceOf(site, first), first.revision.commit, [skillArgument(first, model)]) : null;
  return {
    path: '',
    title: 'DBG Skills: see what a skill needs before you install it',
    scripts: ['home-search.js'],
    description: `Search ${count(counts.skills, 'coding-agent skill')} from ${count(counts.sources, 'repository', 'repositories')}. Each is pinned to an exact commit, with its dependencies, license evidence and scan results.`,
    body: html`<section class="hero wide">
<div class="hero-text">
<h1>Discover better skills. Know what you install.</h1>
<p class="lead">Search ${count(counts.skills, 'listing')} of coding-agent skills. Each one is pinned to a commit and shows what it needs, what its license says, what has been scanned, and whether a person has reviewed it.</p>
${searchForm(site, { big: true })}
<p class="hint">Try: ${topicChips(site, categories.slice(0, 4))}</p>
<p class="hero-actions"><a class="button" href="${sitePath(base, 'docs', 'get-started')}">Get started</a> <a class="button button-quiet" href="${REPO}">GitHub</a></p>
</div>
${demos.length > 0 ? passportDemos(site, demos) : ''}
</section>
<section class="wide stats" aria-label="Catalog numbers">
<dl>
<div><dt>Listings</dt><dd>${counts.skills.toLocaleString('en-US')}</dd></div>
<div><dt>Distinct skills</dt><dd>${distinct ? distinct.distinct.toLocaleString('en-US') : 'Not recorded'}</dd></div>
<div><dt>Packs</dt><dd>${counts.packs.toLocaleString('en-US')}</dd></div>
<div><dt>Repositories read</dt><dd>${counts.sources.toLocaleString('en-US')}</dd></div>
<div><dt>SkillSpector scans complete</dt><dd>${counts.securityComplete.toLocaleString('en-US')} of ${counts.skills.toLocaleString('en-US')} listings</dd></div><div><dt>Built-in checks complete</dt><dd>${counts.builtinComplete.toLocaleString('en-US')} of ${counts.skills.toLocaleString('en-US')} listings</dd></div>
</dl>
<p class="hint">${distinct ? html`${distinct.listed.toLocaleString('en-US')} listings hold ${distinct.distinct.toLocaleString('en-US')} distinct skills. ` : ''}<a href="${sitePath(base, 'security')}">What the scan counts mean</a></p>
</section>
<section class="wide start">
<div>
<h2>Install from the command line</h2>
<ol class="steps">
<li><p><strong>Get DBG.</strong> Nothing changes until you apply a plan.</p>${command('npm install --global ./atharv3142m-developers-became-god-1.0.0.tgz', 'Copy step 1')}<p class="hint">Download the <code>.tgz</code> from the <a href="${REPO}/releases/tag/v1.0.0" rel="noreferrer">v1.0.0 release</a> and check it against <code>SHA256SUMS</code> first.</p></li>
<li><p><strong>Plan.</strong> The plan lists every change and is saved to a file.</p>${command(`dbg-skills init${plan ? `\n${plan}` : ''}`, 'Copy step 2')}</li>
<li><p><strong>Apply.</strong> Only the saved plan is applied. <a href="${sitePath(base, 'docs')}">Read the quickstart</a>.</p>${command('dbg-skills apply plan.json', 'Copy step 3')}</li>
</ol>
</div>
<div>
<h2>Agents, as tested</h2>
<div class="table-wrap" tabindex="0" role="region" aria-label="Recorded host tests, scrollable"><table class="agents-table">
<caption>Recorded host tests, with DBG's test skill. Discovery and uninstall only. No skill was run in a host.</caption>
<thead><tr><th scope="col">Agent</th><th scope="col">System</th><th scope="col">Discovery</th><th scope="col">Uninstall</th><th scope="col">Skill run when asked</th></tr></thead>
<tbody>
<tr><th scope="row" rowspan="3">Claude Code 2.1.358</th><td>Linux, x64</td><td>Passed</td><td>Passed</td><td>Not tested</td></tr>
<tr><td>Windows, x64</td><td>Passed</td><td>Passed</td><td>Not tested</td></tr>
<tr><td>macOS, arm64</td><td>Passed</td><td>Passed</td><td>Not tested</td></tr>
<tr><th scope="row" rowspan="3">Codex 0.180.0</th><td>Linux, x64</td><td>Passed</td><td>Passed</td><td>Not tested</td></tr>
<tr><td>Windows, x64</td><td>Passed</td><td>Passed</td><td>Not tested</td></tr>
<tr><td>macOS, arm64</td><td>Passed</td><td>Passed</td><td>Not tested</td></tr>
<tr><th scope="row">Codex 0.149.1</th><td>Windows, x64</td><td>Passed</td><td>Passed</td><td>Not tested</td></tr>
</tbody>
</table></div>
<p class="hint">Known limits are on the <a href="${sitePath(base, 'docs/versions')}">Versions page</a>.</p>
<p class="hint">Listed means the skill's format is supported. It is not the same as tested. <a href="${sitePath(base, 'docs')}">Host test details</a>.</p>
</div>
</section>
<section class="band"><div class="wide">
<h2>Featured packs</h2>
<ol class="packs-featured">${[...catalog.packs].sort((a, b) => b.skills.length - a.skills.length || (a.slug < b.slug ? -1 : 1)).slice(0, 3).map((pack) => html`<li>
<p class="pack-name"><a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${sourceOf(site, pack).alias} · ${pack.name}</bdi></a></p>
<p class="pack-meta">${sourceLink(site, sourceOf(site, pack))} · ${count(pack.skills.length, 'skill')} · ${packNeeds(catalog, pack)}</p>
<p class="quiet">Contains ${pack.skills.slice(0, 4).map((id, i) => html`${i > 0 ? ', ' : ''}${skillLink(site, id, id.split('/').pop() ?? id)}`)}${pack.skills.length > 4 ? ` and ${pack.skills.length - 4} more` : ''}.</p>
</li>`)}</ol>
<p><a href="${sitePath(base, 'packs')}">Browse all ${count(counts.packs, 'pack')}</a>, with what each one needs. <a href="${sitePath(base, 'explore')}">Browse all ${count(counts.skills, 'listing')}</a>, with filters for license, dependencies and scan status.</p>
<h2>Categories</h2>
<ul class="topics">${categories.map(([name, topic]) => html`<li><a href="${sitePath(base, 'topics', topic.slug)}">${name}</a> <span>${distinctIn(model, topic.skills).length}</span></li>`)}</ul>
</div></section>`,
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
<ul class="topic-list">${[...model.topics].map(([name, topic]) => html`<li><a href="${sitePath(base, 'topics', topic.slug)}">${name}</a><span>${count(distinctIn(model, topic.skills).length, 'skill')}</span></li>`)}</ul>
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
    description: `${count(distinctIn(model, topic.skills).length, 'coding-agent skill')} about ${name}, each pinned to an exact commit.`,
    // Thin pages are of no use in a search engine.
    hidden: distinctIn(model, topic.skills).length < 3,
    body: html`<div class="wide">
${crumbs([[sitePath(base, 'topics'), 'Topics']], name)}
<h1>Skills about ${name}</h1>
<p>${count(distinctIn(model, topic.skills).length, 'skill')}. <a href="${sitePath(base, 'explore')}?${new URLSearchParams({ topic: name })}">Filter this list</a></p>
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

