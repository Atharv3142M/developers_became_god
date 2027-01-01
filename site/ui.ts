// Pieces that several pages share, and the page frame around them.

import type { CatalogRevision, CatalogSkill, CatalogSource } from '../src/catalog/types.ts';
import { githubUrl, html, plain, sitePath, type Markup, type Renderable } from './client/html.js';
import { isHeld, type Distinct, type Model } from './model.ts';

export const REPO = 'https://github.com/Atharv3142M/developers_became_god';

export interface Site {
  model: Model;
  /** Distinct skills among the listed ones, when catalog/duplicates.json matches the snapshot. */
  distinct: Distinct | null;
  /** Starts and ends with a slash. */
  base: string;
  /** Scheme and host without a slash, when the public address is known. */
  origin: string | null;
  /** Search engines may list the pages. Never for made-up data. */
  indexable: boolean;
  /** Whether the privacy and terms pages are built. Off until the owner approves their text. */
  legal: boolean;
  /** The public security file, when one was supplied. Its counts are checked against the snapshot, never shown in place of them. */
  evidence: import('./model.ts').SecurityFile | null;
  /** SHA-256 of the snapshot's bytes. */
  snapshot: string;
  /** Folders whose names change with their content. */
  assets: string;
  data: string;
}

export interface Page {
  /** Path below the base: empty for the home page, otherwise with a slash at the end. */
  path: string;
  title: string;
  description: string;
  section?: string;
  body: Markup;
  scripts?: string[];
  /** Kept out of the sitemap and of search engines. */
  hidden?: boolean;
}

export const NAV: Array<[section: string, label: string]> = [
  ['explore', 'Explore'], ['packs', 'Packs'], ['security', 'Security'], ['docs', 'Docs'],
];

/** Pages whose text the owner has not approved. They are built only with the legal option. */
export const LEGAL_PAGES = ['privacy', 'terms'];

const FOOTER: Array<[title: string, links: Array<[path: string, label: string]>]> = [
  ['Catalog', [['explore', 'Explore skills'], ['packs', 'Packs'], ['sources', 'Sources'], ['topics', 'Topics'], ['changes', 'Changes'], ['compare', 'Compare']]],
  ['Use it', [['docs/get-started', 'Get started'], ['docs/cli', 'Commands'], ['docs/api', 'Read API'], ['docs/mcp', 'MCP server'], ['docs/faq', 'Questions']]],
  ['Project', [['security', 'Security'], ['roadmap', 'Roadmap'], ['contribute', 'Contribute'], ['contact', 'Contact'], ['privacy', 'Privacy (draft)'], ['terms', 'Terms (draft)'], ['notices', 'Notices']]],
];

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'";

/** The logo: a D with a pin centred in its counter. */
export const mark = html`<svg class="mark" viewBox="0 0 64 64" width="32" height="32" aria-hidden="true" focusable="false"><path class="mark-letter" fill-rule="evenodd" d="M12 12H30A20 20 0 0 1 30 52H12Z M20 20V44H30A12 12 0 0 0 30 20Z"/><rect class="mark-pin" x="25" y="26" width="12" height="12" rx="2"/></svg>`;

/** A half-filled circle: the theme control's icon. Its label is in aria-label. */
const THEME_ICON = html`<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill="currentColor"/></svg>`;

export function renderPage(site: Site, page: Page): string {
  const { base, model: { catalog } } = site;
  const home = page.path === '';
  const title = home ? page.title : `${page.title} | DBG Skills`;
  const url = site.origin === null || page.path === '404.html' ? null : `${site.origin}${base}${page.path}`;
  const nav = NAV.map(([section, label]) => html`<li><a href="${sitePath(base, section)}"${page.section === section ? html` aria-current="${page.path === `${section}/` ? 'page' : 'true'}"` : ''}>${label}</a></li>`);
  const checked = catalog.checked;
  return html`<!DOCTYPE html>
<html lang="en" data-base="${base}" data-index="${base}${site.data}/">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${clip(page.description, 200)}">
<meta name="referrer" content="no-referrer">
${site.indexable && !page.hidden ? '' : html`<meta name="robots" content="noindex">
`}${url ? html`<link rel="canonical" href="${url}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${site.origin}${base}${site.assets}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="A dark tile with a D and an amber pin, next to the words: Discover better skills. Know what you install.">
<meta name="twitter:card" content="summary_large_image">
` : ''}<meta property="og:type" content="website">
<meta property="og:site_name" content="DBG Skills">
<meta property="og:title" content="${page.title}">
<meta property="og:description" content="${clip(page.description, 200)}">
<meta name="theme-color" content="#fbfbfa" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0f1113" media="(prefers-color-scheme: dark)">
<link rel="icon" href="${base}${site.assets}/favicon.svg" type="image/svg+xml">
<link rel="icon" href="${base}${site.assets}/favicon.png" type="image/png" sizes="64x64">
<link rel="apple-touch-icon" href="${base}${site.assets}/icon-180.png">
<link rel="preload" href="${base}${site.assets}/fonts/atkinson-hyperlegible-next.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${base}${site.assets}/site.css">
<script src="${base}${site.assets}/theme.js"></script>
${['common.js', ...(page.scripts ?? [])].map((name) => html`<script type="module" src="${base}${site.assets}/${name}"></script>
`)}</head>
<body>
<a class="skip" href="#content">Skip to content</a>
<header class="top">
${catalog.data === 'synthetic' ? html`<p class="notice"><strong>Synthetic data.</strong> Every skill, source, commit and result here is made up for testing. None of it exists.</p>
` : ''}<div class="wide top-row">
<a class="brand" href="${base}">${mark}<span>DBG Skills</span></a>
<nav class="nav" aria-label="Main"><ul>${nav}</ul></nav>
<a class="gh-link" href="${REPO}">GitHub</a>
<button class="palette-open js-only" type="button" data-palette-open aria-keyshortcuts="Control+K Meta+K">Search <kbd>Ctrl K</kbd></button>
<button class="theme js-only" type="button" data-theme-button aria-label="Theme: system" title="Theme: system">${THEME_ICON}</button>
<details class="menu"><summary>Menu</summary><nav aria-label="Main, small screen"><ul>${nav}</ul><button class="theme js-only" type="button" data-theme-button aria-label="Theme: system" title="Theme: system">${THEME_ICON}</button></nav></details>
</div>
</header>
<main id="content" tabindex="-1">
${page.body}
</main>
<footer class="foot">
<div class="wide foot-grid">
<div class="foot-about">
<p><strong>Developers Became God</strong></p>
<p>Stable release 1.0.0. <a href="${REPO}/releases/tag/v1.0.0" rel="noreferrer">Release notes</a>.</p>
<p>${checked ? html`Sources last checked ${checked.oldest.slice(0, 10) === checked.newest.slice(0, 10) ? html`on ${day(checked.newest)}` : html`between ${day(checked.oldest)} and ${day(checked.newest)}`}.` : 'No check time is recorded for this snapshot.'} <a href="${base}catalog.json">Snapshot</a> <code>${site.snapshot.slice(0, 12)}</code></p>
<p><a href="${REPO}">Source code on GitHub</a>, Apache-2.0. Skills keep their own licenses.</p>
<p><a href="${REPO}/issues">Get support on GitHub Issues</a>. Report a vulnerability <a href="${REPO}/security/advisories/new">privately</a>.</p>
</div>
${FOOTER.map(([heading, links]) => html`<nav aria-label="${heading}"><h2>${heading}</h2><ul>${links.filter(([path]) => site.legal || !LEGAL_PAGES.includes(path)).map(([path, label]) => html`<li><a href="${sitePath(base, path)}">${label}</a></li>`)}</ul></nav>`)}
</div>
</footer>
</body>
</html>
`.toString();
}

export function clip(text: string, length: number): string {
  const line = plain(text).replace(/\s+/g, ' ').trim();
  if (line.length <= length) return line;
  const cut = line.slice(0, length - 1);
  const space = cut.lastIndexOf(' ');
  const kept = space > length * 0.6 ? cut.slice(0, space) : cut;
  return `${kept.replace(/[\ud800-\udbff]$/, '').replace(/[.,;:]+$/, '').trimEnd()}…`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The date in UTC. The browser adds how long ago that was. */
export function day(iso: string | null, { age = false }: { age?: boolean | 'check' } = {}): Markup {
  if (iso === null) return html`<span class="unknown">not recorded</span>`;
  const [year, month, date] = iso.slice(0, 10).split('-').map(Number);
  return html`<time datetime="${iso}"${age ? html` data-age="${age === 'check' ? 'check' : 'time'}"` : ''}>${date} ${MONTHS[month - 1]} ${year}</time>`;
}

export function size(bytes: number | null): string {
  if (bytes === null) return 'unknown';
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Links only to github.com. Any other address from a snapshot is shown as text. */
export function outside(url: string | null, label: Renderable): Markup {
  const target = githubUrl(url);
  return target ? html`<a href="${target}" rel="noreferrer">${label}</a>` : html`<span>${label}</span>`;
}

export function refName(revision: CatalogRevision): string {
  if (revision.refKind === 'commit') return 'a fixed commit';
  return `${revision.refKind} ${revision.ref.replace(/^refs\/(heads|tags)\//, '')}`;
}

export function commitLink(source: CatalogSource, commit: string, full = false): Markup {
  return outside(`${source.url}/commit/${commit}`, html`<code>${full ? commit : commit.slice(0, 10)}</code>`);
}

/** Null shows as unknown, never as an empty cell. */
export function facts(items: Array<[label: string, value: Renderable] | null>): Markup {
  return html`<dl class="facts">${items.map((item) => item && html`<div><dt>${item[0]}</dt><dd>${item[1] ?? html`<span class="unknown">Unknown</span>`}</dd></div>`)}</dl>`;
}

export function word(state: { label: string; why: string }, tone = ''): Markup {
  return html`<strong${tone ? html` class="${tone}"` : ''}>${state.label}.</strong> ${state.why}`;
}

export function list(items: Renderable[], empty: string): Markup {
  return items.length === 0 ? html`<p class="quiet">${empty}</p>` : html`<ul class="plain">${items.map((item) => html`<li>${item}</li>`)}</ul>`;
}

/** One value per name. Commands have to be copied exactly, so nothing is wrapped by hand. */
export function command(text: string, label = 'Copy command'): Markup {
  // A line may break between words, never inside an option such as `--ref`.
  const lines = text.split('\n').map((line, i) => html`${i > 0 ? '\n' : ''}${line.split(' ').map((part, at) => html`${at > 0 ? ' ' : ''}<span class="word">${part}</span>`)}`);
  return html`<div class="command-box"><div class="command"><pre tabindex="0"><code>${lines}</code></pre><button type="button" class="copy js-only" data-copy="${text}">${label}</button></div></div>`;
}

export function code(text: string): Markup {
  return html`<pre tabindex="0"><code>${text}</code></pre>`;
}

export function table(head: string[], rows: Renderable[][], label: string): Markup {
  return html`<div class="scroll" role="region" aria-label="${label}" tabindex="0"><table><thead><tr>${head.map((name) => html`<th scope="col">${name}</th>`)}</tr></thead><tbody>${rows.map((row) => html`<tr>${row.map((cell) => html`<td>${cell}</td>`)}</tr>`)}</tbody></table></div>`;
}

export function crumbs(items: Array<[href: string, label: string]>, here: string): Markup {
  return html`<nav class="crumbs" aria-label="Breadcrumb"><ol>${items.map(([href, label]) => html`<li><a href="${href}"><bdi>${label}</bdi></a></li>`)}<li aria-current="page"><bdi>${here}</bdi></li></ol></nav>`;
}

export function skillLink(site: Site, id: string, fallback: string): Markup {
  const skill = site.model.skills.get(id);
  return skill ? html`<a href="${sitePath(site.base, 'skills', skill.slug)}"><bdi>${skill.name}</bdi></a>` : html`<bdi>${fallback}</bdi>`;
}

export function sourceLink(site: Site, source: CatalogSource): Markup {
  return html`<a href="${sitePath(site.base, 'sources', source.slug)}"><bdi>${source.alias}</bdi></a>`;
}

/** Starts an issue with facts that are already public. The reader sends it, or doesn't. */
export function issueLink(title: string, lines: string[]): string {
  const query = new URLSearchParams({ title: clip(title, 120), body: lines.map((line) => clip(line, 300)).join('\n') });
  return `${REPO}/issues/new?${query}`;
}

export function sourceOf(site: Site, skill: { source: string }): CatalogSource {
  return site.model.sources.get(skill.source) as CatalogSource;
}

/** The skill as a figure: a filled block with its name, standing on what it needs. */
export function stack(site: Site, skill: CatalogSkill, options: { link?: boolean } = {}): Markup {
  const { requires, unresolved, status } = skill.dependency;
  const shown = requires.slice(0, 6);
  const open = unresolved.slice(0, Math.max(0, 6 - shown.length));
  const rest = requires.length + unresolved.length - shown.length - open.length;
  const held = isHeld(skill);
  const top = html`<span class="stack-name"><bdi>${skill.name}</bdi></span><code>${skill.revision.commit.slice(0, 10)}</code>`;
  return html`<div class="stack">
<div class="stack-top${status === 'blocked' ? ' stack-top--blocked' : held ? ' stack-top--held' : ''}">${options.link ? html`<a href="${sitePath(site.base, 'skills', skill.slug)}">${top}</a>` : top}</div>
${shown.length + open.length === 0 ? '' : html`<ul class="stack-low">${shown.map((edge) => html`<li class="stack-needed">${skillLink(site, edge.skill, edge.name)}</li>`)}${open.map((edge) => html`<li class="stack-open"><bdi>${clip(edge.target, 40)}</bdi><span>not reviewed</span></li>`)}${rest > 0 ? html`<li class="stack-rest">and ${rest} more</li>` : ''}</ul>`}
</div>`;
}
