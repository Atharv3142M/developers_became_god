// Home, explore, topics and the change feed.

import type { Catalog, CatalogChange, CatalogSkill } from '../../src/catalog/types.ts';
import { html, sitePath, type Markup } from '../client/html.js';
import { facetList, pager, skillRow, sortOptions } from '../client/rows.js';
import { parseState, search } from '../client/search.js';
import { CHANGE, count, LICENSE, needsLabel, SCAN } from '../client/words.js';
import { planCommand, scanKey, skillArgument } from '../model.ts';
import { command, commitLink, crumbs, day, REPO, skillLink, sourceLink, sourceOf, stack, type Page, type Site } from '../ui.ts';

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
  const labels = ['Needs nothing else', 'Needs other skills', 'Needs attention'];
  return html`<aside class="passport" aria-labelledby="passport-demo">
<h2 id="passport-demo">Skill Passport</h2>
<p class="hint">Real skills from the snapshot. Pick one to see its state.</p>
${skills.map((skill, i) => html`<input class="pick" type="radio" name="passport-demo" id="pick-${i}"${i === 0 ? ' checked' : ''}><label class="pick-label" for="pick-${i}">${labels[i] ?? skill.name}</label>`)}
<div class="passport-panels">${skills.map((skill, i) => passportPanel(site, skill, i, catalog))}</div>
</aside>`;
}

function passportPanel(site: Site, skill: CatalogSkill, i: number, catalog: Catalog): Markup {
  const source = sourceOf(site, skill);
  const scan = scanKey(skill, catalog);
  const license = skill.license ? (skill.license.licenses[0] ?? LICENSE[skill.license.status]?.label ?? skill.license.status) : 'Not recorded';
  const version = skill.revision.refKind === 'tag' ? skill.revision.ref.replace('refs/tags/', '') : 'Pinned to a commit';
  const inspect = `dbg-skills passport ${source.alias} --ref ${skill.revision.commit} --skill ${skillArgument(skill, site.model)}`;
  return html`<div class="passport-panel" id="demo-${i}">
<p class="passport-name"><a href="${sitePath(site.base, 'skills', skill.slug)}"><bdi>${skill.name}</bdi></a> <span class="quiet">from ${sourceLink(site, source)}</span></p>
<dl class="passport-facts">
<div><dt>Version</dt><dd><code>${version}</code></dd></div>
<div><dt>Commit</dt><dd><code>${skill.revision.commit.slice(0, 12)}</code></dd></div>
<div><dt>License</dt><dd>${license}</dd></div>
<div><dt>Dependencies</dt><dd>${needsLabel(skill.dependency.status, skill.dependency.requires.length)}</dd></div>
<div><dt>Security scan</dt><dd>${SCAN[scan].label}</dd></div>
<div><dt>Attention</dt><dd>${skill.attention.length === 0 ? 'Nothing recorded' : `${skill.attention.length} open ${skill.attention.length === 1 ? 'reason' : 'reasons'}`}</dd></div>
</dl>
${stack(site, skill, { link: true })}
${command(inspect, 'Copy inspect command')}
<details class="evidence"><summary>Evidence for this skill</summary>
<p>Pinned to commit <code>${skill.revision.commit}</code> in ${sourceLink(site, source)}. The scan is ${SCAN[scan].label.toLowerCase()}, so DBG has no scan result to show for it. ${skill.attention.length === 0 ? 'Nothing is recorded as needing attention.' : `${skill.attention.length} open ${skill.attention.length === 1 ? 'reason is' : 'reasons are'} recorded on its page.`}</p>
</details>
</div>`;
}

export function home(site: Site): Page {
  const { model, base } = site;
  const { catalog } = model;
  const { counts } = catalog;
  const distinct = site.distinct;
  const reliesOn = (skill: CatalogSkill) => skill.dependency.requires.length + skill.dependency.unresolved.length > 0;
  const pick = (test: (skill: CatalogSkill) => boolean) => catalog.skills.find(test) ?? null;
  const demos = [
    pick((skill) => !reliesOn(skill) && skill.attention.length === 0 && skill.license?.status === 'consistent'),
    pick((skill) => skill.name === 'systematic-debugging' && reliesOn(skill)) ?? pick(reliesOn),
    pick((skill) => skill.attention.length > 0),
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
<p class="lead">Search ${count(counts.skills, 'listing')} of coding-agent skills. Each one is pinned to a commit and shows what it needs, what its license says and what has been scanned.</p>
${searchForm(site, { big: true })}
<p class="hint">Try: ${topicChips(site, categories.slice(0, 4))}</p>
</div>
${demos.length > 0 ? passportDemos(site, demos) : ''}
</section>
<section class="wide stats" aria-label="Catalog numbers">
<dl>
<div><dt>Listings</dt><dd>${counts.skills.toLocaleString('en-US')}</dd></div>
<div><dt>Distinct skills</dt><dd>${distinct ? distinct.distinct.toLocaleString('en-US') : 'Not recorded'}</dd></div>
<div><dt>Packs</dt><dd>${counts.packs.toLocaleString('en-US')}</dd></div>
<div><dt>Repositories read</dt><dd>${counts.sources.toLocaleString('en-US')}</dd></div>
<div><dt>Security scans completed</dt><dd>${counts.securityComplete.toLocaleString('en-US')} of ${counts.skills.toLocaleString('en-US')}</dd></div>
</dl>
<p class="hint">${distinct ? html`${distinct.listed.toLocaleString('en-US')} listings hold ${distinct.distinct.toLocaleString('en-US')} distinct skills, because one skill can be published by several plugins.` : 'Counts come from the snapshot.'} A scan count of zero means nobody has scanned the skills yet. It does not mean they are clean. <a href="${sitePath(base, 'security')}">How the scans work and what they miss</a>.</p>
</section>
<section class="wide start">
<div>
<h2>Install from the command line</h2>
<p><code>dbg-skills</code> shows the plan first, then makes the change only when you apply it. It is not on npm yet. <a href="${sitePath(base, 'docs')}">Read the quickstart</a>.</p>
${command(`git clone ${REPO}\ncd developers_became_god\nnpm install --global .\ndbg-skills init${plan ? `\n${plan}\ndbg-skills apply plan.json` : ''}`, 'Copy commands')}
</div>
<div>
<h2>Agents, as tested</h2>
<p>For DBG 1.0.0-rc.1, the install, list and removal checks passed in Claude Code 2.1.358 and Codex 0.180.0 on Linux, Windows and macOS. Those checks used DBG's own test skill, not a listed skill.</p>
<p class="hint">Not run yet: whether an agent invokes a skill when asked, activates it on its own, loads its linked files, or gives correct output. Listed means the skill's format is supported, which is not the same as tested.</p>
</div>
</section>
<section class="band"><div class="wide">
<h2>Featured packs</h2>
<ol class="packs-featured">${[...catalog.packs].sort((a, b) => b.skills.length - a.skills.length || (a.slug < b.slug ? -1 : 1)).slice(0, 3).map((pack) => html`<li>
<p><a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${pack.name}</bdi></a> <span class="quiet">from ${sourceLink(site, sourceOf(site, pack))}, ${count(pack.skills.length, 'skill')}</span></p>
<p class="quiet">Contains ${pack.skills.slice(0, 4).map((id, i) => html`${i > 0 ? ', ' : ''}${skillLink(site, id, id.split('/').pop() ?? id)}`)}${pack.skills.length > 4 ? ` and ${pack.skills.length - 4} more` : ''}.</p>
</li>`)}</ol>
<p><a href="${sitePath(base, 'packs')}">Browse all ${count(counts.packs, 'pack')}</a>, with what each one needs. <a href="${sitePath(base, 'explore')}">Browse all ${count(counts.skills, 'listing')}</a>, with filters for license, dependencies and scan status.</p>
<h2>Categories</h2>
<ul class="topics">${categories.map(([name, topic]) => html`<li><a href="${sitePath(base, 'topics', topic.slug)}">${name}</a> <span>${topic.skills.length}</span></li>`)}</ul>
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

