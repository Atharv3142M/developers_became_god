// Two skills side by side. Everything comes from the same snapshot as the pages.

import { html, sitePath } from './html.js';
import { dataUrl, loadIndex } from './index-data.js';
import { count, COVERAGE, HOST_EVIDENCE, HOSTS, LICENSE, NEEDS, REVIEW, SCAN, VERSION } from './words.js';

const page = document.querySelector('[data-compare]');
const base = document.documentElement.dataset.base;
const form = page.querySelector('form');
const result = page.querySelector('[data-result]');
const names = page.querySelector('datalist');
const put = (element, markup) => { element.innerHTML = markup.toString(); };
const SLUG = /^[a-z0-9._-]+(\/[a-z0-9._-]+){2,}$/;

const items = (list) => (list.length === 0 ? 'None recorded' : html`<ul class="plain">${list.map((item) => html`<li>${item}</li>`)}</ul>`);
const say = (state) => html`${state.label}. <span class="quiet">${state.why}</span>`;

const ROWS = [
  ['Description', (skill) => skill.description ?? 'None given'],
  ['Source', (skill) => skill.sourceAlias],
  ['Commit', (skill) => html`<code>${skill.revision.commit.slice(0, 10)}</code>`],
  ['Version', (skill) => say(VERSION[skill.versionState])],
  ['Coverage', (skill) => say(COVERAGE[skill.revision.coverage])],
  ['Other skills', (skill) => say(NEEDS[skill.dependency.status])],
  ['Requires', (skill) => items(skill.dependency.requires.map((edge) => edge.name))],
  ['Mentions not reviewed', (skill) => items([...new Set(skill.dependency.unresolved.map((edge) => edge.target))])],
  ['Conflicts', (skill) => items(skill.dependency.conflicts)],
  ['License', (skill) => html`${skill.license?.licenses.length ? `${skill.license.licenses.join(', ')}. ` : ''}${say(LICENSE[skill.license?.status ?? 'not-recorded'])}`],
  ['Security scan', (skill) => say(SCAN[skill.scan])],
  ['Scripts', (skill) => items(skill.scripts)],
  ['Host features', (skill) => items([...new Set([...skill.capabilities.declared, ...skill.capabilities.mentioned])])],
  ['Tested in', (skill) => items(skill.hosts.map((host) => `${HOSTS[host.host]}: ${HOST_EVIDENCE[host.evidence].label.toLowerCase()}`))],
  ['Review', (skill) => say(REVIEW[skill.review?.decision ?? 'none'])],
  ['Files', (skill) => count(skill.files.length, 'file')],
  ['Recorded versions', (skill) => String(skill.versions.length)],
];

async function show(a, b) {
  const wrong = [a, b].find((slug) => !SLUG.test(slug));
  if (wrong !== undefined) return put(result, html`<div class="empty"><h2>That is not a skill’s address</h2><p>Write it as owner/repository/skill, for example with the suggestions in the two fields.</p></div>`);
  put(result, html`<p>Loading both skills</p>`);
  const load = async (slug) => {
    const answer = await fetch(dataUrl(`skills/${slug.split('/').map(encodeURIComponent).join('/')}.json`));
    if (answer.status === 404) return null;
    if (!answer.ok) throw new Error(String(answer.status));
    return answer.json();
  };
  let both;
  try {
    both = await Promise.all([load(a), load(b)]);
  } catch {
    put(result, html`<div class="empty"><h2>The skills didn’t load</h2><p>Check your connection and try again.</p><p><button type="button" data-retry>Try again</button></p></div>`);
    result.querySelector('[data-retry]').addEventListener('click', () => show(a, b));
    return undefined;
  }
  const missing = [a, b].filter((_, at) => both[at] === null);
  if (missing.length > 0) return put(result, html`<div class="empty"><h2>Not in this catalog</h2><p>There is no skill at ${missing.map((slug, i) => html`${i > 0 ? ' or ' : ''}<code>${slug}</code>`)}.</p></div>`);
  document.title = `${both[0].name} and ${both[1].name} compared | DBG Skills`;
  const cells = ROWS.map(([label, value]) => [label, ...both.map((skill) => html`${value(skill)}`)]);
  const same = cells.filter(([, left, right]) => left.toString() === right.toString()).length;
  return put(result, html`<p>${same} of ${cells.length} facts are the same. The others are marked.</p>
<div class="scroll" role="region" aria-label="Comparison" tabindex="0"><table class="compare"><thead><tr><td></td>${both.map((skill) => html`<th scope="col"><a href="${sitePath(base, 'skills', skill.slug)}"><bdi>${skill.name}</bdi></a><br><span class="quiet">${skill.sourceAlias}</span></th>`)}</tr></thead>
<tbody>${cells.map(([label, left, right]) => html`<tr${left.toString() === right.toString() ? '' : html` class="differs"`}><th scope="row">${label}${left.toString() === right.toString() ? '' : html`<span class="tag">differs</span>`}</th><td>${left}</td><td>${right}</td></tr>`)}</tbody></table></div>`);
}

const params = new URLSearchParams(location.search);
const [a, b] = ['a', 'b'].map((name) => (params.get(name) ?? '').trim().toLowerCase().slice(0, 400));
form.elements.a.value = a;
form.elements.b.value = b;
if (a !== '' && b !== '') {
  page.querySelector('[data-example]')?.remove();
  show(a, b);
} else if (a !== '') form.elements.b.focus();

// Fifty suggestions at most, so a large catalog doesn't slow the fields down.
async function suggest(event) {
  let rows;
  try {
    rows = await loadIndex();
  } catch {
    return; // The fields still work without suggestions.
  }
  const text = event.target.value.trim().toLowerCase();
  put(names, html`${rows.filter((row) => row.slug.includes(text)).slice(0, 50).map((row) => html`<option value="${row.slug}"></option>`)}`);
}
for (const field of [form.elements.a, form.elements.b]) for (const kind of ['focus', 'input']) field.addEventListener(kind, suggest);
