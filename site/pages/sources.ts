// Packs and sources.

import type { CatalogPack, CatalogSkill, CatalogSource } from '../../src/catalog/types.ts';
import { html, sitePath, type Markup } from '../client/html.js';
import { skillRow } from '../client/rows.js';
import { count, COVERAGE, FRESHNESS, HOSTS, NEEDS } from '../client/words.js';
import { isHeld, planCommand, skillArgument } from '../model.ts';
import { REPO, command, commitLink, crumbs, day, facts, issueLink, list, outside, refName, skillLink, sourceLink, sourceOf, table, word, type Page, type Site } from '../ui.ts';
import { feed, rowOf } from './catalog.ts';

const hostName = (id: string) => (Object.hasOwn(HOSTS, id) ? HOSTS[id as keyof typeof HOSTS] : id === 'portable' ? 'a manifest that names no agent' : id);

function onlyNative(pack: CatalogPack): string[] {
  const { hooks, mcpServers, commands, agents } = pack.nativeOnly;
  return [hooks.length > 0 && count(hooks.length, 'hook file'), mcpServers && 'MCP servers', commands && 'commands', agents && 'agents'].filter((item) => item !== false);
}

export function packs(site: Site): Page {
  const { model: { catalog }, base } = site;
  const listings = catalog.packs.reduce((total, pack) => total + pack.skills.length, 0);
  const standalone = catalog.packs.reduce((total, pack) => total + pack.dependencyCounts.standalone, 0);
  const withPlugin = catalog.packs.filter((pack) => onlyNative(pack).length > 0).length;
  const sourceCount = new Set(catalog.packs.map((pack) => pack.source)).size;
  const sorted = [...catalog.packs].sort((a, b) => a.name.localeCompare(b.name));
  return {
    path: 'packs/', section: 'packs', title: 'Packs',
    description: 'Groups of coding-agent skills that a publisher ships together, with what each one needs before you take a skill from it.',
    body: html`<div class="wide">
<h1>Packs</h1>
<p class="lead">A pack is a group of skills that its publisher ships together. You can often take one skill out of it. Some skills need others in the same pack, or parts that only the publisher’s own plugin brings.</p>
${catalog.packs.length === 0 ? html`<p class="quiet">This snapshot has no packs.</p>` : html`<dl class="stat-strip">
<div><dt>Packs</dt><dd>${catalog.packs.length}<small>from ${count(sourceCount, 'source')}</small></dd></div>
<div><dt>Skill listings</dt><dd>${listings}<small>${site.distinct ? `${count(site.distinct.distinct, 'distinct skill')} once copies are grouped.` : 'A skill can appear in more than one pack or source.'}</small></dd></div>
<div><dt>Can be taken alone</dt><dd>${standalone}<small>Listings with no requirement that is still unreviewed.</small></dd></div>
<div><dt>Need the plugin</dt><dd>${withPlugin}<small>Packs with hooks, commands, agents or MCP servers that DBG leaves out.</small></dd></div>
</dl>
<ul class="pack-rows">
<li class="pack-head" aria-hidden="true"><span>Pack</span><span>Source</span><span>Skills</span><span>Can be taken alone</span><span>Only in the plugin</span></li>
${sorted.map((pack) => html`<li>
<span class="pack-name"><a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${pack.name}</bdi></a>${pack.version ? html` <code>${pack.version}</code>` : ''}</span>
<span class="pack-source"><span class="pack-k">Source </span>${sourceLink(site, sourceOf(site, pack))}</span>
<span class="pack-n"><span class="pack-k">Skills </span>${pack.skills.length}</span>
<span class="pack-n"><span class="pack-k">Can be taken alone </span>${pack.dependencyCounts.standalone}</span>
<span class="pack-plugin"><span class="pack-k">Only in the plugin </span>${onlyNative(pack).join(', ') || 'Nothing recorded'}</span>
</li>`)}
</ul>`}
</div>`,
  };
}

export function packPages(site: Site): Page[] {
  return site.model.catalog.packs.map((pack) => packPage(site, pack));
}

function packPage(site: Site, pack: CatalogPack): Page {
  const { model, base } = site;
  const source = sourceOf(site, pack);
  const skills = pack.skills.map((id) => model.skills.get(id)).filter((skill): skill is CatalogSkill => skill !== undefined);
  const ready = skills.filter((skill) => !isHeld(skill) && skill.dependency.status === 'standalone' && skill.revision.commit === pack.revision.commit);
  const held = skills.filter((skill) => !ready.includes(skill));
  const plan = planCommand(source, pack.revision.commit, ready.map((skill) => skillArgument(skill, model)));
  const native = onlyNative(pack);
  const relation = { requires: 'requires', recommends: 'recommends', conflicts: 'conflicts with' };
  return {
    path: `packs/${pack.slug}/`, section: 'packs', title: `${pack.name}, a pack from ${source.alias}`,
    description: `${count(skills.length, 'skill')} from ${source.alias} at one commit: which stand alone, which need others, and what only the native plugin brings.`,
    body: html`<div class="wide">
${crumbs([[sitePath(base, 'packs'), 'Packs'], [sitePath(base, 'sources', source.slug), source.alias]], pack.name)}
<h1><bdi>${pack.name}</bdi></h1>
<p class="lead">${count(skills.length, 'skill')} from ${sourceLink(site, source)}${pack.version ? html`, version ${pack.version}` : ''}.</p>
<div class="detail"><div class="detail-main">
<section><h2>Take some of its skills</h2>
${ready.length === 0 ? html`<p>None of its skills can be planned alone right now. The list below says why for each.</p>` : html`<p>${ready.length === skills.length ? 'Nothing known stops a plan for any of them.' : `Nothing known stops a plan for ${ready.length} of ${skills.length}. This command plans those and leaves out the rest.`} It lists every file and changes nothing in your project.</p>
${plan ? command(plan, 'Copy plan command') : html`<p class="quiet">A name in this pack is not safe to paste into a shell, so no command is shown.</p>`}`}
${held.length > 0 ? html`<details><summary>Why ${count(held.length, 'skill is', 'skills are')} left out</summary><ul class="plain">${held.map((skill) => html`<li>${skillLink(site, skill.id, skill.name)}: ${NEEDS[skill.dependency.status].label.toLowerCase()}${skill.scripts.length > 0 ? ', has scripts' : ''}</li>`)}</ul></details>` : ''}
</section>
<section><h2>Take the whole pack</h2>
<p>${pack.nativePlugins.length > 0 ? html`The publisher ships plugin manifests for ${pack.nativePlugins.map(hostName).join(', ')}. Follow the publisher’s own instructions to install it: ${outside(source.url, 'open the repository')}.` : 'No plugin manifest was found.'}</p>
<p>${native.length > 0 ? `Only the plugin brings its ${native.join(', ')}. DBG installs skills and leaves those out.` : 'DBG found no hooks, commands, agents or MCP servers in it.'}</p>
${pack.nativeOnly.hooks.length > 0 ? list(pack.nativeOnly.hooks.map((path) => html`<code>${path}</code>`), '') : ''}
</section>
<section><h2>How its skills depend on each other</h2>
${pack.relations.length === 0 ? html`<p>No reviewed relation is recorded. ${pack.dependencyCounts['needs-review'] > 0 ? `${count(pack.dependencyCounts['needs-review'], 'skill mentions', 'skills mention')} another skill, and nobody has said whether that one is required.` : ''}</p>` : table(['Skill', '', 'Skill', 'Known from'], pack.relations.map((edge) => [skillLink(site, edge.from, edge.from), relation[edge.relation], skillLink(site, edge.to, edge.to), edge.basis === 'recipe' ? 'a reviewed recipe' : 'the source text']), 'Relations')}
</section>
<section><h2>Skills</h2><ul class="skills">${skills.map((skill) => skillRow(rowOf(site, skill.slug), base))}</ul></section>
</div>
<aside class="detail-side" aria-label="Facts">${facts([
      ['Source', sourceLink(site, source)], ['Commit', commitLink(source, pack.revision.commit)], ['Taken from', html`${refName(pack.revision)}, committed ${day(pack.revision.committedAt)}`], ['Coverage', word(COVERAGE[pack.revision.coverage])],
      ...(Object.entries(pack.dependencyCounts) as Array<[keyof typeof NEEDS, number]>).filter(([, n]) => n > 0).map(([status, n]): [string, string] => [NEEDS[status].label, count(n, 'skill')]),
    ])}</aside></div>
</div>`,
  };
}

export function sources(site: Site): Page {
  const { model: { catalog } } = site;
  const stars = catalog.sources.some((source) => source.stars !== null);
  return {
    path: 'sources/', section: 'sources', title: 'Sources',
    description: 'The public GitHub repositories that the DBG catalog reads, each at an exact commit.',
    body: html`<div class="wide">
<h1>Sources</h1>
<p class="lead">The catalog reads these public GitHub repositories. Being listed means that DBG reads a repository. It doesn’t mean that the publisher takes part, or that anyone checked who they are.</p>
${table(['Repository', 'Follows', 'Shown commit', 'Skills', 'Last checked', ...(stars ? ['Repository stars'] : [])], catalog.sources.map((source) => [
      sourceLink(site, source), follows(source), commitLink(source, source.revision.commit), source.skills, source.checkedAt ? html`${day(source.checkedAt)}${source.freshness === 'stale' ? ', overdue' : ''}` : 'Not recorded', ...(stars ? [source.stars?.toLocaleString('en-US') ?? 'Not recorded'] : []),
    ]), 'Sources')}
<h2>Skills left out for their license</h2>
<p>A skill is listed only under a clear permissive license. Some skills in these repositories are left out because their license is share-alike, weak-copyleft, unrecognized or restricted. The counts per repository, and the reason for each, are in <a href="${REPO}/blob/main/docs/provenance.md" rel="noreferrer">the provenance notes</a>.</p>
<h2>Suggest a source, or take yours out</h2>
<p><a href="${issueLink('Suggest a source', ['Repository (owner/name):', 'License:', 'Why it helps:'])}" rel="noreferrer">Suggest a repository</a>. Someone looks at its license and content before it is added.</p>
<p>If you publish one of these repositories and don’t want it here, <a href="${issueLink('Take a source out of the catalog', ['Repository (owner/name):', '', 'Please send this from an account that can write to the repository.'])}" rel="noreferrer">ask for its removal</a>. You don’t need to give a reason.</p>
</div>`,
  };
}

const follows = (source: CatalogSource): string => (source.tracks === 'releases' ? 'releases' : source.tracks.replace(/^branch:/, 'branch '));

export function sourcePages(site: Site): Page[] {
  const { model, base } = site;
  return model.catalog.sources.map((source) => {
    const skills = model.catalog.skills.filter((skill) => skill.source === source.id);
    const packs_ = model.catalog.packs.filter((pack) => pack.source === source.id);
    const recent = model.catalog.changes.filter((change) => change.source === source.id).slice(0, 10);
    const packList: Markup | string = packs_.length > 0 ? html`${packs_.map((pack, i) => html`${i > 0 ? ', ' : ''}<a href="${sitePath(base, 'packs', pack.slug)}"><bdi>${pack.name}</bdi></a>`)}` : 'None';
    return {
      path: `sources/${source.slug}/`, section: 'sources', title: source.alias,
      description: `${count(skills.length, 'skill')} that DBG found in ${source.alias}, at commit ${source.revision.commit.slice(0, 10)}.`,
      body: html`<div class="wide">
${crumbs([[sitePath(base, 'sources'), 'Sources']], source.alias)}
<h1><bdi>${source.alias}</bdi></h1>
<p class="lead">${count(skills.length, 'skill')} at one commit. ${outside(source.url, 'Open the repository on GitHub')}</p>
<div class="detail"><div class="detail-main">
<section><h2>Skills</h2><ul class="skills">${skills.map((skill) => skillRow(rowOf(site, skill.slug), base))}</ul></section>
<section><h2>Recorded changes</h2>${feed(site, recent, { from: false })}</section>
</div>
<aside class="detail-side" aria-label="Facts">${facts([
        ['Commit', commitLink(source, source.revision.commit)], ['Taken from', html`${refName(source.revision)}, committed ${day(source.revision.committedAt)}`], ['Follows', follows(source)],
        ['Last checked', source.checkedAt ? html`${day(source.checkedAt, { age: 'check' })}.` : word(FRESHNESS.unknown)],
        ['Coverage', html`${word(COVERAGE[source.revision.coverage])}${source.revision.gaps.length > 0 ? list(source.revision.gaps, '') : ''}`],
        ['Packs', packList], ['Repository stars', source.stars === null ? 'Not recorded' : `${source.stars.toLocaleString('en-US')}. Stars are not installs.`],
        ['Publisher', html`The GitHub account <bdi>${source.alias.split('/')[0]}</bdi>. Nobody checked who is behind it.`], ['Repository id', html`<code>${source.id}</code>`],
      ])}</aside></div>
</div>`,
    };
  });
}
