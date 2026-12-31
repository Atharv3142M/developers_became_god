// The block figure and a row of the skill list. The build and the browser share
// them, so a page looks the same before and after the script takes over.

import { html, sitePath } from './html.js';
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

export function skillRow(row, base, { stars = false } = {}) {
  const stopped = row.states.includes('attention');
  const stale = row.states.includes('stale');
  const removed = row.states.includes('removed-upstream');
  const partly = row.states.includes('read-partly');
  const notes = [removed && 'Removed upstream', stale && 'Check overdue', partly && 'Read partly', row.states.includes('reviewed') && 'Reviewed by a person'].filter(Boolean);
  return html`<li class="skill">
<div class="skill-figure">${blocks({ needs: row.needs, requires: row.requires, unresolved: row.unresolved, stopped })}</div>
<div class="skill-main">
<h3 class="skill-name"><a href="${sitePath(base, 'skills', row.slug)}"><bdi>${row.name}</bdi></a></h3>
<p class="skill-from"><bdi>${row.source.alias}</bdi>${stars ? html` <span class="quiet">${row.source.stars === null ? 'stars not recorded' : count(row.source.stars, 'repository star')}</span>` : ''}</p>
<p class="skill-about">${row.description === null ? html`<span class="quiet">The publisher gave no description.</span>` : html`<bdi>${row.description}</bdi>`}</p>
${notes.length > 0 ? html`<p class="skill-notes">${notes.map((note) => html`<span class="tag">${note}</span> `)}</p>` : ''}
</div>
<dl class="skill-facts">
<div><dt>Other skills</dt><dd class="needs-${row.needs}" title="${NEEDS[row.needs].why}">${needsLabel(row.needs, row.requires)}</dd></div>
<div><dt>License</dt><dd${Object.hasOwn(LICENSE, row.license) ? html` class="quiet" title="${LICENSE[row.license].why}"` : ''}>${licenseLabel(row.license)}</dd></div>
<div><dt>Scan</dt><dd class="scan-${row.scan}" title="${SCAN[row.scan].why}">${SCAN[row.scan].label}</dd></div>
</dl>
</li>`;
}
