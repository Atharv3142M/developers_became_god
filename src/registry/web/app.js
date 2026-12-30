// Catalog page. All upstream text is inserted with textContent, never as HTML.

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

async function api(path) {
  const response = await fetch(path, { headers: { accept: 'application/json' } });
  const body = await response.json();
  if (!response.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
  return body;
}

const STATUS_LABEL = {
  standalone: 'Standalone',
  'needs-siblings': 'Needs siblings',
  'needs-review': 'Needs review',
  blocked: 'Blocked',
};
const STATE_LABEL = { current: 'Current', 'not-current': 'Not current', 'removed-upstream': 'Removed upstream' };

/** Same words as the license menu in index.html. */
const LICENSE_LABEL = {
  multiple: 'Several licenses named',
  unrecognized: 'License not recognized',
  'none-found': 'No license found',
  incomplete: 'License not fully read',
  'not-recorded': 'License not recorded',
};
function licenseText(license) {
  if (license?.status === 'consistent') return license.licenses[0];
  if (license?.status === 'declared-only') return `${license.licenses[0]} (declared, no text found)`;
  return LICENSE_LABEL[license?.status ?? 'not-recorded'];
}

const hostName = (host) => host ?? 'portable (Agent Plugin)';
const short = (sha) => (sha ? sha.slice(0, 7) : '—');
const refName = (ref) => ref.replace(/^refs\/(heads|tags)\//, '');
const badge = (cls, text, title) => el('span', { class: `badge ${cls}`, text, title });
const commitLink = (source, commit) => el('a', { href: `${source.url}/tree/${commit}`, target: '_blank', rel: 'noreferrer noopener', class: 'mono', text: short(commit) });

// ---------------------------------------------------------------------------
// Routing: #q=…, #skill=…, #pack=…, #changes, #sources

let lastQuery = null;
let activeId = null;

function parseHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (location.hash === '#changes') return { view: 'changes' };
  if (location.hash === '#sources') return { view: 'sources' };
  return { view: 'search', q: params.get('q') ?? lastQuery?.q ?? 'debugging', kind: params.get('kind') ?? '', license: params.get('license') ?? '', skill: params.get('skill'), pack: params.get('pack') };
}

function setHash(params) {
  // An empty q is kept: a link without q would open the default search.
  const next = `#${new URLSearchParams(Object.entries(params).filter(([key, v]) => v || key === 'q')).toString()}`;
  if (location.hash !== next) location.hash = next;
  else route();
}

async function route() {
  const state = parseHash();
  for (const view of ['search', 'changes', 'sources']) $(`${view}-view`).hidden = state.view !== view;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.dataset.view === state.view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (state.view === 'changes') return loadChanges(true);
  if (state.view === 'sources') return loadSources();
  $('q').value = state.q;
  $('kind').value = state.kind;
  $('license').value = state.license;
  if (!lastQuery || ['q', 'kind', 'license'].some((key) => lastQuery[key] !== state[key])) await runSearch(state.q, state.kind, state.license);
  activeId = state.skill ?? state.pack ?? null;
  markActive();
  // On a narrow screen the detail sits below the results.
  if (activeId && matchMedia('(max-width: 860px)').matches) $('detail').scrollIntoView();
  if (state.skill) await showSkill(state.skill);
  else if (state.pack) await showPack(state.pack);
}

// ---------------------------------------------------------------------------
// Search

async function runSearch(q, kind, license) {
  lastQuery = { q, kind, license };
  const params = new URLSearchParams({ q });
  if (kind) params.set('kind', kind);
  if (license) params.set(license in LICENSE_LABEL ? 'licenseStatus' : 'license', license);
  const results = $('results');
  try {
    const body = await api(`/v1/search?${params}`);
    const skills = body.results.filter((hit) => hit.kind === 'skill').length;
    $('search-meta').textContent = `${body.total} results for “${q}”${body.nextCursor ? `, showing the first ${body.results.length}` : ''} · ${skills} skills, ${body.results.length - skills} packs · catalog generation ${body.generation}`;
    results.replaceChildren(...body.results.map(renderHit));
    if (body.results.length === 0) results.append(el('li', { class: 'meta', text: 'Nothing matched. Try “debug”, “test” or “review”.' }));
  } catch (error) {
    $('search-meta').textContent = `Search failed: ${error.message}`;
  }
}

function renderHit(hit) {
  const open = () => setHash({ ...lastQuery, [hit.kind]: hit.id });
  const facts =
    hit.kind === 'skill'
      ? [
          badge(hit.dependency.status, STATUS_LABEL[hit.dependency.status], hit.dependency.summary),
          hit.review?.decision === 'approved-standalone' ? badge('reviewed', 'Reviewed') : null,
          hit.versionState !== 'current' ? badge(hit.versionState, STATE_LABEL[hit.versionState]) : null,
          el('span', { class: 'chip', text: licenseText(hit.license) }),
          el('span', { class: 'chip', text: hit.pack ? `Part of pack ${hit.pack.name}` : 'Individual skill' }),
        ]
      : [
          el('span', { class: 'chip', text: `${hit.skills} skill${hit.skills === 1 ? '' : 's'}` }),
          hit.matchedSkills.length ? el('span', { class: 'chip', text: `matches ${hit.matchedSkills.join(', ')}` }) : null,
          hit.nativePlugins.length ? el('span', { class: 'chip', text: `native plugin: ${hit.nativePlugins.join(', ')}` }) : null,
        ];
  return el(
    'li',
    {},
    el(
      'button',
      { class: 'result', type: 'button', 'data-id': hit.id, onclick: open },
      el('div', { class: 'row' }, el('span', { class: 'name', text: hit.name }), badge('kind', hit.kind === 'skill' ? 'Skill' : 'Pack')),
      hit.kind === 'skill' && hit.description ? el('p', { class: 'desc', text: hit.description }) : null,
      el('div', { class: 'facts' }, ...facts),
      el('div', { class: 'facts', style: null }, el('span', { class: 'chip', text: `${hit.source.alias} @ ${refName(hit.revision.ref)} · ${short(hit.revision.commit)}` })),
    ),
  );
}

function markActive() {
  for (const node of document.querySelectorAll('.result')) node.setAttribute('aria-current', String(node.dataset.id === activeId));
}

// ---------------------------------------------------------------------------
// Detail

function revisionFacts(source, revision, extra = []) {
  return el(
    'dl',
    { class: 'grid' },
    el('dt', { text: 'Source' }), el('dd', {}, el('a', { href: source.url, target: '_blank', rel: 'noreferrer noopener', text: source.alias }), ` (${source.id})`),
    el('dt', { text: 'Pinned revision' }), el('dd', {}, `${refName(revision.ref)} (${revision.refKind}) → `, commitLink(source, revision.commit)),
    el('dt', { text: 'Committed' }), el('dd', { text: revision.committedAt ?? 'unknown' }),
    el('dt', { text: 'Scan coverage' }), el('dd', { text: revision.coverage }),
    ...extra,
  );
}

async function showSkill(id) {
  const detail = $('detail');
  detail.replaceChildren(el('p', { class: 'empty', text: 'Loading…' }));
  let skill;
  try {
    skill = await api(`/v1/skills/${encodeURIComponent(id)}`);
    if (activeId !== id) return; // another result was opened while this one loaded
  } catch (error) {
    if (activeId === id) detail.replaceChildren(el('p', { class: 'empty', text: error.message }));
    return;
  }
  const dep = skill.dependency;
  const children = [
    el(
      'header',
      {},
      el('h2', { text: skill.name }),
      badge(dep.status, STATUS_LABEL[dep.status]),
      skill.review?.decision === 'approved-standalone' ? badge('reviewed', 'Reviewed') : null,
      badge(skill.versionState, STATE_LABEL[skill.versionState], skill.stateNote),
    ),
    skill.description ? el('p', { class: 'lead', text: skill.description }) : null,
    revisionFacts(skill.source, skill.revision, [
      el('dt', { text: 'Install unit' }),
      el('dd', {}, skill.pack ? ['Part of pack ', el('a', { href: `#${new URLSearchParams({ ...lastQuery, pack: skill.pack.id })}`, text: skill.pack.name })] : 'Individual skill'),
      el('dt', { text: 'License evidence' }), el('dd', { text: licenseText(skill.license) }),
      el('dt', { text: 'Path' }), el('dd', { class: 'mono', text: skill.path }),
      el('dt', { text: 'Digest' }), el('dd', { class: 'mono', text: skill.digest ?? 'none (unverified files)' }),
    ]),
    el('div', { class: `callout ${dep.status}` }, el('p', { text: dep.summary }), explainStatus(skill)),
  ];

  if (skill.tryIt) children.push(renderTryIt(skill.tryIt));

  children.push(el('h3', { text: `Required siblings (${dep.requiredSiblings.length})` }));
  children.push(
    dep.requiredSiblings.length
      ? el('ul', { class: 'plain' }, dep.requiredSiblings.map((item) => el('li', {}, el('strong', { text: item.name }), ` · ${item.reason}`)))
      : el('p', { class: 'meta', text: 'No reviewed edge requires another skill.' }),
  );

  children.push(el('h3', { text: `Still needs review (${dep.unresolved.length})` }));
  children.push(
    dep.unresolved.length
      ? el('ul', { class: 'plain' }, dep.unresolved.map((item) => el('li', {}, el('strong', { text: item.target }), ` · ${item.explanation}`, ...item.evidence.slice(0, 1).map((ev) => el('blockquote', { text: `${ev.path}:${ev.line} · ${ev.excerpt}` })))))
      : el('p', { class: 'meta', text: 'Nothing unresolved.' }),
  );
  if (dep.blockers.length) {
    children.push(el('h3', { text: 'Blockers' }), el('ul', { class: 'plain' }, dep.blockers.map((item) => el('li', { text: `${item.code}: ${item.message}` }))));
  }

  children.push(el('h3', { text: `Supporting files in the slice (${skill.supportingFiles.length})` }));
  children.push(
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', { text: 'Path' }), el('th', { text: 'Belongs to' }), el('th', { text: 'Bytes' }))),
      el('tbody', {}, skill.supportingFiles.map((file) => el('tr', {}, el('td', { class: 'mono', text: file.path }), el('td', { text: file.owner }), el('td', { text: file.size ?? '?' })))),
    ),
  );

  children.push(el('h3', { text: 'License evidence' }), renderLicense(skill));

  const excluded = [...skill.excluded.hooks.map((h) => `hook ${h.path}: ${h.reason}`), ...skill.excluded.manifests.map((m) => `manifest ${m.path}: ${m.reason}`)];
  if (excluded.length) children.push(el('h3', { text: 'Left out of the slice' }), el('ul', { class: 'plain' }, excluded.map((text) => el('li', { text }))));

  if (skill.capabilityHints.length) {
    children.push(el('h3', { text: 'Capability hints (evidence, not requirements)' }), el('ul', { class: 'plain' }, skill.capabilityHints.map((hint) => el('li', { text: `${hint.capability} · ${hint.evidence.map((ev) => `${ev.path}:${ev.line}`).join(', ')}` }))));
  }

  children.push(el('h3', { text: 'Install targets' }));
  children.push(el('ul', { class: 'plain' }, skill.installTargets.map((target) => el('li', { text: target.target === 'module' ? 'Skill slice, version pinned by a project lock' : `Native ${hostName(target.host)} plugin, version owned by the host${target.hooks.length ? `, brings hooks ${target.hooks.join(', ')}` : ''}` }))));

  children.push(el('h3', { text: `Version history (${skill.versions.length})` }));
  children.push(
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', { text: 'Digest' }), el('th', { text: 'Seen at' }), el('th', { text: 'State' }))),
      el('tbody', {}, [...skill.versions].reverse().map((version) =>
        el('tr', {},
          el('td', { class: 'mono', text: version.digest.slice(0, 19) + '…', title: version.digest }),
          el('td', {}, version.observations.map((obs, i) => [i ? ', ' : '', `${refName(obs.ref)} `, commitLink(skill.source, obs.commit)])),
          el('td', {}, version.current ? badge('current', 'Current') : badge('kind', 'Earlier'), version.review ? [' ', badge('reviewed', 'Reviewed')] : null),
        ))),
    ),
  );
  const changes = el('div', {});
  children.push(changes);
  detail.replaceChildren(...children);
  if (skill.versions.length > 1) await renderDiff(changes, skill.id, skill.versions.at(-2), skill.versions.at(-1));
}

async function renderDiff(target, id, before, after) {
  const params = new URLSearchParams({ from: before.digest, to: after.digest });
  let diff;
  try {
    diff = await api(`/v1/skills/${encodeURIComponent(id)}/diff?${params}`);
  } catch (error) {
    target.append(el('p', { class: 'meta', text: `Could not load the changes: ${error.message}` }));
    return;
  }
  const lines = [];
  const add = (label, group) => {
    for (const kind of ['added', 'removed', 'changed']) for (const item of group[kind] ?? []) lines.push(`${label} ${kind}: ${item}`);
  };
  add('File', diff.files);
  add('Dependency', diff.dependencies);
  add('Capability hint', diff.capabilityHints);
  add('Executable', diff.executables);
  target.append(
    el('h3', { text: `Changes from ${refName(diff.from.revision.ref)} to ${refName(diff.to.revision.ref)}` }),
    el('ul', { class: 'plain' }, lines.map((text) => el('li', { text }))),
  );
}

function explainStatus(skill) {
  switch (skill.dependency.status) {
    case 'needs-review':
      return el('p', { text: 'You can browse this skill and its files. It is not offered as a standalone slice until a reviewed recipe settles the references below. The full pack is available through its native plugin.' });
    case 'blocked':
      return el('p', { text: 'This slice cannot be installed as-is at this commit.' });
    case 'needs-siblings':
      return el('p', { text: 'Reviewed edges say these siblings come along, all from the same commit.' });
    default:
      return el('p', { text: 'No sibling skills, hooks or unverified links are needed.' });
  }
}

function renderLicense(skill) {
  const { license } = skill;
  if (!license) return el('p', { class: 'meta', text: `None was recorded for commit ${short(skill.revision.commit)}, so its license is unknown here.` });
  const lines = [
    ...license.files.map((file) => `${file.path} · ${file.unread ? `not read: ${file.unread}` : file.kind === 'notice' ? 'notice' : file.spdx ? `${file.spdx} text` : 'text not recognized'}`),
    ...license.declarations.map((item) => `${item.path}${item.line ? `:${item.line}` : ''} · declares “${item.value}”`),
  ];
  return el('div', {},
    lines.length ? el('ul', { class: 'plain' }, lines.map((text) => el('li', { text }))) : null,
    el('p', { class: 'meta', text: `${license.licenses.length > 1 ? `Names ${license.licenses.join(', ')}. ` : ''}${license.status === 'none-found' ? 'No license file or declaration was found. That is not permission to use the skill. ' : ''}Evidence for you to read, not legal advice.` }),
  );
}

function renderTryIt(tryIt) {
  return el(
    'section',
    { class: 'tryit', 'aria-label': 'Try it in Claude Code' },
    el('h3', { text: 'Try it in Claude Code' }),
    el('p', {}, tryIt.matchesReviewedDigest
      ? '✓ The copy in this checkout matches the reviewed digest exactly.'
      : `⚠ The copy in this checkout does not match the reviewed digest (local ${tryIt.localDigest}). Check out the reviewed commit first.`),
    el('ol', {}, tryIt.steps.map((step) => el('li', {}, step.title, el('pre', { text: step.command })))),
    el('p', {}, el('strong', { text: 'How to confirm it loaded' })),
    el('ul', { class: 'plain' }, tryIt.confirm.map((text) => el('li', { text }))),
  );
}

async function showPack(id) {
  const detail = $('detail');
  detail.replaceChildren(el('p', { class: 'empty', text: 'Loading…' }));
  let pack;
  try {
    pack = await api(`/v1/packages/${encodeURIComponent(id)}`);
    if (activeId !== id) return;
  } catch (error) {
    if (activeId === id) detail.replaceChildren(el('p', { class: 'empty', text: error.message }));
    return;
  }
  const openSkill = (skillId) => (event) => {
    event.preventDefault();
    setHash({ ...lastQuery, skill: skillId });
  };
  detail.replaceChildren(
    el('header', {}, el('h2', { text: pack.name }), badge('kind', 'Pack'), pack.version ? badge('kind', `v${pack.version}`) : null),
    revisionFacts(pack.source, pack.revision),
    el('h3', { text: `Skills (${pack.skills.length})` }),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', { text: 'Skill' }), el('th', { text: 'As a slice' }), el('th', { text: 'License evidence' }))),
      el('tbody', {}, pack.skills.map((skill) => el('tr', {},
        el('td', {}, el('a', { href: '#', onclick: openSkill(skill.id), text: skill.name })),
        el('td', {}, badge(skill.dependency.status, STATUS_LABEL[skill.dependency.status], skill.dependency.summary)),
        el('td', { text: licenseText(skill.license) }),
      ))),
    ),
    el('h3', { text: 'Hooks (recorded, never run)' }),
    pack.hooks.length ? el('ul', { class: 'plain' }, pack.hooks.map((hook) => el('li', { text: `${hook.path} · ${hook.events.join(', ') || 'no events parsed'}` }))) : el('p', { class: 'meta', text: 'None.' }),
    el('h3', { text: 'Install targets' }),
    el('ul', { class: 'plain' }, pack.installTargets.map((target) => el('li', { text: target.target === 'module' ? 'Skill slices, version pinned by a project lock' : `Native ${hostName(target.host)} plugin, version owned by the host${target.hooks.length ? ` (hooks: ${target.hooks.join(', ')})` : ''}${target.mcpServers ? ', declares MCP servers' : ''}` }))),
  );
}

// ---------------------------------------------------------------------------
// Change feed and sources

let changeCursor = 0;

function describeEvent(event) {
  switch (event.type) {
    case 'source-added': return `${event.alias} (${event.source})`;
    case 'observation-recorded': return `${event.source} ${refName(event.ref)} → ${short(event.commit)} · ${event.coverage} · ${event.modules} skills`;
    case 'version-observed': return `${event.name} ${event.digest.slice(0, 19)}… at ${short(event.commit)}`;
    case 'ancestry-recorded': return `${short(event.base)}…${short(event.head)} is ${event.status}`;
    case 'pointer-advanced': {
      const m = event.modules;
      return `${event.channel}: ${event.from ? short(event.from.commit) : 'none'} → ${short(event.to.commit)} (${event.basis}) · ${m.added.length} added, ${m.changed.length} changed, ${m.removed.length} removed`;
    }
    case 'pointer-held': return `${event.channel}: kept ${event.current ? short(event.current.commit) : 'none'}, not ${short(event.candidate.commit)} · ${event.reason}: ${event.message}`;
    case 'review-recorded': return `${event.module} ${event.digest.slice(0, 19)}… · ${event.decision}`;
    case 'license-recorded': return `${event.source} at ${short(event.commit)} · ${event.skills} skill${event.skills === 1 ? '' : 's'}`;
    case 'source-withdrawn':
    case 'source-readmitted': return `${event.source} · ${event.reason}`;
    default: return '';
  }
}

async function loadChanges(reset) {
  if (reset) {
    changeCursor = 0;
    $('changes').replaceChildren();
  }
  let body;
  try {
    body = await api(`/v1/changes?cursor=${changeCursor}&limit=100`);
  } catch (error) {
    $('changes').append(el('li', { text: `Could not load changes: ${error.message}` }));
    return;
  }
  changeCursor = body.nextCursor;
  $('changes').append(...body.events.map((event) => el('li', {}, el('span', { class: 'seq', text: `#${event.seq}` }), el('span', { class: 'type', text: event.type }), el('span', { text: describeEvent(event) }))));
  $('more-changes').hidden = changeCursor >= body.generation;
}

async function loadSources() {
  let body;
  try {
    body = await api('/v1/sources');
  } catch (error) {
    $('sources').replaceChildren(el('p', { class: 'empty', text: `Could not load sources: ${error.message}` }));
    return;
  }
  $('sources').replaceChildren(...body.sources.map((source) => el('div', { class: 'source' },
    el('h2', {}, el('a', { href: source.url, target: '_blank', rel: 'noreferrer noopener', text: source.alias })),
    el('p', { class: 'meta', text: `${source.id} · ${source.observations.length} observation${source.observations.length === 1 ? '' : 's'}` }),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', { text: 'Channel' }), el('th', { text: 'Current' }))),
      el('tbody', {}, source.channels.map((channel) => el('tr', {}, el('td', { class: 'mono', text: channel.channel.split('#')[1] }), el('td', {}, channel.current ? [`${refName(channel.current.ref)} `, commitLink(source, channel.current.commit)] : 'none yet')))),
    ),
  )));
}

// ---------------------------------------------------------------------------

$('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  setHash({ q: $('q').value.trim(), kind: $('kind').value, license: $('license').value });
});
$('more-changes').addEventListener('click', () => loadChanges(false));
window.addEventListener('hashchange', route);
if (!location.hash) history.replaceState(null, '', '#q=debugging');
route();
