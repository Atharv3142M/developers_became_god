// The block figure and a row of the skill list. The build and the browser share
// them, so a page looks the same before and after the script takes over.

import { html, sitePath } from './html.js';
import { SORTS, terms, toParams } from './search.js';
import { count, licenseLabel, LICENSE, needsLabel, NEEDS, SCAN } from './words.js';

const SIZE = 13;
const EDGE = 2.5;
const GAP = 3;
const WIDTH = 3 * SIZE + 2 * GAP;

/** A block with round outside corners and square inside ones, like the logo. */
function hollow(x, y, kind) {
  const inner = SIZE - 2 * EDGE;
  if (kind === 'open') return html`<rect class="b-open" x="${x + 1}" y="${y + 1}" width="${SIZE - 2}" height="${SIZE - 2}" rx="2" stroke-width="2" stroke-dasharray="3 2"/>`;
  const r = 2.6;
  const side = SIZE - 2 * r;
  return html`<path class="b-needed" fill-rule="evenodd" d="M${x + r} ${y}h${side}a${r} ${r} 0 0 1 ${r} ${r}v${side}a${r} ${r} 0 0 1 -${r} ${r}h-${side}a${r} ${r} 0 0 1 -${r} -${r}v-${side}a${r} ${r} 0 0 1 ${r} -${r}zM${x + EDGE} ${y + EDGE}v${inner}h${inner}v-${inner}z"/>`;
}

/**
 * One block for the skill, standing on what it needs. Solid outlines are
 * required skills, dashed ones are mentions that nobody has explained. The
 * figure is decoration for sighted readers: the text next to it says the same.
 */
export function blocks({ needs, requires, unresolved, stopped }) {
  const below = [...Array(requires).fill('needed'), ...Array(unresolved).fill('open')];
  const shown = below.length > 3 ? below.slice(0, 2) : below;
  const slots = below.length > 3 ? 3 : below.length;
  const left = (WIDTH - (slots * SIZE + Math.max(0, slots - 1) * GAP)) / 2;
  const top = slots === 0 ? SIZE + GAP : 0;
  const middle = (WIDTH - SIZE) / 2;
  const tone = needs === 'blocked' ? 'b-top b-top--blocked' : stopped ? 'b-top b-top--held' : 'b-top';
  const inset = stopped || needs === 'blocked' ? 1.25 : 0;
  return html`<svg class="blocks" viewBox="0 0 ${WIDTH} ${2 * SIZE + GAP}" width="${WIDTH}" height="${2 * SIZE + GAP}" aria-hidden="true" focusable="false"><rect class="${tone}" x="${middle + inset}" y="${top + inset}" width="${SIZE - 2 * inset}" height="${SIZE - 2 * inset}" rx="2.6"/>${needs === 'blocked' ? html`<path class="b-bar" d="M${middle + 3.5} ${top + SIZE - 3.5}l${SIZE - 7} -${SIZE - 7}"/>` : ''}${shown.map((kind, at) => hollow(left + at * (SIZE + GAP), SIZE + GAP, kind))}${below.length > 3 ? [0, 1, 2].map((dot) => html`<rect class="b-more" x="${left + 2 * (SIZE + GAP) + 1 + dot * 4}" y="${SIZE + GAP + SIZE / 2 - 1}" width="2.5" height="2.5"/>`) : ''}</svg>`;
}

export function skillRow(row, base, { stars = false, picked = false } = {}) {
  const stopped = row.states.includes('attention');
  const removed = row.states.includes('removed-upstream');
  const stale = row.states.includes('stale');
  const partly = row.states.includes('read-partly');
  const notes = [removed && 'Removed upstream', stale && 'Check overdue', partly && 'Read partly', row.states.includes('reviewed') && 'Reviewed by a person', row.copy > 0 && count(row.copy, 'other location', 'other locations')].filter(Boolean);
  const tone = row.needs === 'blocked' ? ' skill--blocked' : stopped ? ' skill--held' : '';
  // The mark is a letter, not only a colour, so the status reads without colour.
  const mark = row.needs === 'blocked' ? html`<span class="mark-status" aria-hidden="true">×</span>` : stopped ? html`<span class="mark-status" aria-hidden="true">!</span>` : '';
  return html`<li class="skill${tone}">
<div class="skill-figure">${blocks({ needs: row.needs, requires: row.requires, unresolved: row.unresolved, stopped })}</div>
<div class="skill-main">
<div class="skill-title"><h3 class="skill-name"><a href="${sitePath(base, 'skills', row.slug)}"><bdi>${row.name}</bdi></a></h3><p class="skill-from"><bdi>${row.source.alias}</bdi>${row.ambiguous ? html` · <span class="quiet"><bdi>${row.slug.split('/').slice(-2, -1)[0] ?? row.slug}</bdi></span>` : ''}${stars ? html` · <span class="quiet">${row.source.stars === null ? 'stars not recorded' : count(row.source.stars, 'repository star')}</span>` : ''}</p></div>
<p class="skill-about">${row.description === null ? html`<span class="quiet">The publisher gave no description.</span>` : html`<bdi>${row.description}</bdi>`}</p>
</div>
<div class="skill-side">
<p class="skill-status">${mark}${stopped ? html`<strong>${NEEDS[row.needs].label}</strong>` : ''}${notes.length > 0 ? html`${notes.map((note) => html`<span class="tag">${note}</span>`)}` : ''}</p>
<label class="pick"><input type="checkbox" name="compare" value="${row.slug}"${picked ? html` checked` : ''}> <span>Compare</span></label>
<p class="skill-links"><a href="${sitePath(base, 'skills', row.slug)}">Details<span class="visually-hidden"> for ${row.name}</span></a> <a href="${sitePath(base, 'compare')}?a=${encodeURIComponent(row.slug)}">Compare<span class="visually-hidden"> ${row.name}</span></a>${row.inspect === null ? '' : html` <button type="button" class="copy js-only" data-copy="${row.inspect}" aria-label="Copy inspect command for ${row.name}">Copy inspect</button>`}</p>
</div>
<dl class="skill-facts">
<div><dt>Other skills</dt><dd class="needs-${row.needs}" title="${NEEDS[row.needs].why}">${needsLabel(row.needs, row.requires)}</dd></div>
<div><dt>License</dt><dd${Object.hasOwn(LICENSE, row.license) ? html` class="quiet" title="${LICENSE[row.license].why}"` : ''}>${licenseLabel(row.license)}</dd></div>
<div><dt>Scan</dt><dd class="scan-${row.scan}" title="${SCAN[row.scan].why}">${SCAN[row.scan].label}</dd></div>
</dl>
</li>`;
}

/** Filter groups. The form is posted nowhere: the script reads it. */
export function facetList(facets) {
  return html`${facets.filter((facet) => facet.values.length > 0).map((facet) => html`<fieldset><legend>${facet.label}</legend>${some(facet)}</fieldset>`)}`;
}

const FACET_ROWS = 8;
function some(facet) {
  const option = ({ value, text, count: n, chosen }) => html`<label class="facet"><input type="checkbox" name="${facet.key}" value="${value}"${chosen ? html` checked` : ''}> <span>${text}</span> <span class="facet-n">${n}</span></label>`;
  const { values } = facet;
  if (values.length <= FACET_ROWS + 2) return html`${values.map(option)}`;
  const rest = values.slice(FACET_ROWS);
  return html`${values.slice(0, FACET_ROWS).map(option)}<details data-more="${facet.key}"${rest.some((value) => value.chosen) ? html` open` : ''}><summary>${rest.length} more</summary>${rest.map(option)}</details>`;
}

export function sortOptions(state) {
  const searching = terms(state.q).length > 0;
  return html`${Object.entries(SORTS).filter(([key]) => key !== 'relevance' || searching).map(([key, label]) => html`<option value="${key}"${key === state.sort ? html` selected` : ''}>${label}</option>`)}`;
}

/** Real links, so a page can be opened in a new tab or sent to someone. */
export function pager({ page, pages }, state) {
  if (pages <= 1) return html``;
  const link = (to, label) => html`<a href="?${toParams({ ...state, page: to }).toString()}" data-page="${to}">${label}</a>`;
  return html`${page > 1 ? link(page - 1, 'Previous page') : ''}<span>Page ${page} of ${pages}</span>${page < pages ? link(page + 1, 'Next page') : ''}`;
}
