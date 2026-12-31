// Search, facets, sorting and paging over the compact index. The build uses it
// for the pages that work without JavaScript, the browser for everything else,
// and the tests check it once for both.

import { freshnessAt } from './freshness.js';
import { inspectCommand as sharedInspect } from './commands.js';
import { FRESHNESS, HOSTS, licenseLabel, NEEDS, REVIEW, SCAN, COVERAGE, VERSION } from './words.js';
import { OVERALL } from './status.js';

export const INDEX_VERSION = 3;
export const PAGE_SIZE = 40;
const MAX_QUERY = 200;
const SUFFIXES = ['ing', 'ers', 'er', 'ed', 'es', 's'];
const HOST_IDS = Object.keys(HOSTS);

// Facet values also come from the address bar, so only own keys count.
const textOf = (words, value) => (Object.hasOwn(words, value) ? words[value].label ?? words[value] : value);

const hostText = (value) => {
  if (value === 'untested') return 'No test recorded';
  const [host, kind] = value.split(':');
  const name = textOf(HOSTS, host);
  return kind === 'tested' ? `${name}: tested` : `${name}: native plugin`;
};

const STATE_TEXT = {
  plannable: OVERALL['no-known-blocker'].label,
  attention: OVERALL['needs-review'].label,
  reviewed: 'Reviewed by a person',
  'not-reviewed': REVIEW.none.label,
  'read-partly': COVERAGE.partial.label,
  stale: FRESHNESS.stale.label,
  'check-unknown': FRESHNESS.unknown.label,
  'not-current': VERSION['not-current'].label,
  'removed-upstream': VERSION['removed-upstream'].label,
  blocked: OVERALL.blocked.label,
};

/** The three exclusive states: every skill has exactly one of them. */
export const OVERALL_STATES = ['plannable', 'attention', 'blocked'];

export const FACETS = [
  { key: 'topic', label: 'Topic', values: (row) => row.topics, text: (value) => value },
  { key: 'needs', label: 'Other skills', values: (row) => [row.needs], text: (value) => textOf(NEEDS, value), order: Object.keys(NEEDS) },
  { key: 'state', label: 'Status', values: (row) => row.states.filter((state) => OVERALL_STATES.includes(state)), text: (value) => textOf(STATE_TEXT, value), order: OVERALL_STATES },
  // Reviews and checks answer other questions, so they are a group of their own, folded by default.
  { key: 'review', label: 'Human review and checks', values: (row) => row.states.filter((state) => !OVERALL_STATES.includes(state)), text: (value) => textOf(STATE_TEXT, value), order: Object.keys(STATE_TEXT).filter((state) => !OVERALL_STATES.includes(state)) },
  { key: 'scan', label: 'Security scan', values: (row) => [row.scan], text: (value) => textOf(SCAN, value), order: Object.keys(SCAN) },
  { key: 'license', label: 'License evidence', values: (row) => [row.license], text: licenseLabel },
  { key: 'host', label: 'Hosts', values: (row) => row.hosts, text: hostText },
  { key: 'source', label: 'Source', values: (row) => [row.source.slug], text: (value) => value },
  // The owner of the repository, such as `obra` for `obra/superpowers`.
  { key: 'publisher', label: 'Publisher', values: (row) => [publisherOf(row.source.alias)], text: (value) => value },
];

export function publisherOf(alias) {
  return alias.split('/')[0] || alias;
}

export const SORTS = {
  relevance: 'Best match',
  changed: 'Latest recorded change',
  name: 'Name',
  evidence: 'Most evidence',
  stars: 'Repository stars',
};

/** The states that a row can have besides its dependencies, license and scan. */
export const STATES = Object.keys(STATE_TEXT);

/** Freshness is judged on the visitor's date, so the build-time labels are replaced. */
const BUILD_FRESHNESS = ['stale', 'check-unknown'];

export function decode(meta, rows, now = Date.now()) {
  // A name used twice in one source (two folders, one skill each) is marked, so both rows can say where they are.
  const named = new Map();
  for (const [, name, , source] of rows) named.set(`${source}|${name}`, (named.get(`${source}|${name}`) ?? 0) + 1);
  return rows.map(([slug, name, description, source, topics, pack, needs, requires, unresolved, license, hosts, states, scan, changed, evidence, commit, copy = 0, argument = '', ref = '']) => {
    const checked = freshnessAt(meta.sources[source][3] ?? null, now);
    const shown = checked === 'stale' ? 'stale' : checked === 'unknown' ? 'check-unknown' : null;
    const names = states.map((at) => STATES[at]).filter((state) => !BUILD_FRESHNESS.includes(state));
    return decodeRow(meta, { slug, name, description, source, topics, pack, needs, requires, unresolved, license, hosts, scan, changed, evidence, commit, copy, argument, ref, ambiguous: (named.get(`${source}|${name}`) ?? 0) > 1 }, shown ? [...names, shown] : names);
  });
}

function decodeRow(meta, { slug, name, description, source, topics, pack, needs, requires, unresolved, license, hosts, scan, changed, evidence, commit, copy, argument, ref, ambiguous }, states) {
  return {
    /** The inspect command, the same one the skill page shows. */
    inspect: sharedInspect(meta.sources[source][1], ref, argument),
    slug,
    name,
    description,
    ambiguous,
    /** Other locations of the same skill: a count, or -1 when this row is one of the copies. */
    copy,
    source: { slug: meta.sources[source][0], alias: meta.sources[source][1], stars: meta.sources[source][2], checkedAt: meta.sources[source][3] ?? null },
    topics: topics.map((at) => meta.topics[at]),
    pack: pack < 0 ? null : meta.packs[pack],
    needs: FACETS[1].order[needs],
    requires,
    unresolved,
    license,
    hosts: hosts.length === 0 ? ['untested'] : hosts,
    states,
    scan,
    changed,
    evidence,
    commit,
    text: {
      name: name.toLowerCase(),
      parts: words(name),
      description: spaced(description ?? ''),
      topics: spaced(topics.map((at) => meta.topics[at]).join(' ')),
      from: spaced(`${meta.sources[source][1]} ${pack < 0 ? '' : meta.packs[pack]}`),
    },
  };
}

const words = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

const spaced = (text) => ` ${words(text).join(' ')} `;

/** Words to look for. Common endings are dropped, so `debugging` finds `debug`. */
export function terms(query) {
  const found = new Set();
  for (const word of words(query.slice(0, MAX_QUERY))) {
    const suffix = SUFFIXES.find((end) => word.length - end.length >= 4 && word.endsWith(end));
    found.add(suffix ? word.slice(0, -suffix.length).replace(/([b-df-hj-np-tv-z])\1$/, '$1') : word);
  }
  return [...found];
}

/** How many edits a term may be off and still count as a typo. Short words must be exact. */
export function typos(term) {
  if (term.length >= 8) return 2;
  return term.length >= 5 ? 1 : 0;
}

/** Levenshtein distance is at most `max`: insertions, deletions and changes, each one edit. */
export function near(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let least = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      least = Math.min(least, current[j]);
    }
    if (least > max) return false;
    previous = current;
  }
  return previous[b.length] <= max;
}

/** The words as typed, before endings are dropped. A name that has the same word wins. */
export function exactWords(query) {
  return words(query.slice(0, MAX_QUERY)).filter((word) => word.length >= 3);
}

/** 0 when a term is missing. A name counts most, then topics, then the description. A typo in a name still counts, for less. */
export function score(row, wanted, exact = []) {
  let total = 0;
  for (const term of wanted) {
    // A word of one or two letters, such as `ci`, has to match a whole word.
    const start = term.length > 2 ? ` ${term}` : ` ${term} `;
    let points = 0;
    if (row.text.parts.includes(term)) points = 12;
    else if (row.text.parts.some((part) => part.startsWith(term))) points = 9;
    else if (term.length > 2 && row.text.name.includes(term)) points = 5;
    else if (row.text.parts.some((part) => near(part, term, typos(term)))) points = 3;
    if (row.text.topics.includes(start)) points += 4;
    if (row.text.description.includes(start)) points += 3;
    if (row.text.from.includes(start)) points += 2;
    if (points === 0) return 0;
    total += points;
  }
  // The word as typed is a whole word of the name, so `debugging` beats `debug-guides`.
  if (total > 0 && exact.some((word) => row.text.parts.includes(word))) total += 6;
  return total;
}

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a, b) => byText(a.text.name, b.text.name) || byText(a.slug, b.slug);
const ORDER = {
  changed: (a, b) => b.changed - a.changed || byName(a, b),
  name: byName,
  evidence: (a, b) => b.evidence - a.evidence || byName(a, b),
  stars: (a, b) => (b.source.stars ?? -1) - (a.source.stars ?? -1) || byName(a, b),
};

export function parseState(params) {
  const q = (params.get('q') ?? '').slice(0, MAX_QUERY);
  const filters = {};
  for (const { key } of FACETS) {
    const values = [...new Set(params.getAll(key))].filter((value) => value !== '').slice(0, 20);
    if (values.length > 0) filters[key] = values;
  }
  const fallback = terms(q).length > 0 ? 'relevance' : 'changed';
  const asked = params.get('sort') ?? '';
  const sort = Object.hasOwn(SORTS, asked) && (asked !== 'relevance' || fallback === 'relevance') ? asked : fallback;
  const page = /^[1-9]\d{0,5}$/.test(params.get('page') ?? '') ? Number(params.get('page')) : 1;
  return { q, filters, sort, page };
}

export function toParams(state) {
  const params = new URLSearchParams();
  if (state.q.trim() !== '') params.set('q', state.q.trim());
  for (const { key } of FACETS) for (const value of state.filters[key] ?? []) params.append(key, value);
  if (state.sort !== (terms(state.q).length > 0 ? 'relevance' : 'changed')) params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  return params;
}

/**
 * Suggestions for the search box: the best skills for the words typed so far,
 * and topics that contain one of them. Uses the same matching as the results.
 */
export function suggest(rows, query, { skills = 6, topics = 4 } = {}) {
  const wanted = terms(query.slice(0, MAX_QUERY));
  if (wanted.length === 0) return { skills: [], topics: [] };
  const best = rows
    .filter((row) => row.copy >= 0)
    .map((row) => ({ row, points: score(row, wanted, exactWords(query)) }))
    .filter((item) => item.points > 0)
    .sort((a, b) => b.points - a.points || byName(a.row, b.row));
  const found = new Set();
  for (const { row } of best) for (const topic of row.topics) {
    const words = topic.toLowerCase();
    if (wanted.some((term) => words.includes(term) || near(words, term, typos(term)))) found.add(topic);
  }
  return {
    skills: best.slice(0, skills).map((item) => item.row),
    topics: [...found].sort(byText).slice(0, topics),
  };
}

export function search(rows, state, size = PAGE_SIZE) {
  const wanted = terms(state.q);
  // A query of punctuation only has no words, so nothing can match it.
  const hopeless = wanted.length === 0 && state.q.trim() !== '';
  const active = FACETS.map((facet) => state.filters[facet.key] ?? null);
  const counts = FACETS.map(() => new Map());
  const matched = [];
  for (const row of hopeless ? [] : rows) {
    // A copy of a skill that another row shows is not listed.
    if (row.copy < 0) continue;
    const points = wanted.length === 0 ? 1 : score(row, wanted, exactWords(state.q));
    if (points === 0) continue;
    // A facet's numbers ignore its own choice, so they show what else is there.
    let failed = -1;
    let failures = 0;
    const values = FACETS.map((facet, at) => {
      const own = facet.values(row);
      if (active[at] && !active[at].some((value) => own.includes(value))) {
        failed = at;
        failures += 1;
      }
      return own;
    });
    if (failures > 1) continue;
    for (let at = 0; at < FACETS.length; at += 1) {
      if (failures === 1 && at !== failed) continue;
      for (const value of values[at]) counts[at].set(value, (counts[at].get(value) ?? 0) + 1);
    }
    if (failures === 0) matched.push({ row, points });
  }
  const order = ORDER[state.sort];
  matched.sort((a, b) => (order ? order(a.row, b.row) : b.points - a.points || ORDER.evidence(a.row, b.row)));

  const pages = Math.max(1, Math.ceil(matched.length / size));
  const page = Math.min(state.page, pages);
  const facets = FACETS.map((facet, at) => {
    for (const value of active[at] ?? []) if (!counts[at].has(value)) counts[at].set(value, 0);
    const list = [...counts[at]].map(([value, n]) => ({ value, text: facet.text(value), count: n, chosen: active[at]?.includes(value) ?? false }));
    list.sort((a, b) => (facet.order ? facet.order.indexOf(a.value) - facet.order.indexOf(b.value) : b.count - a.count || byText(a.value, b.value)));
    return { key: facet.key, label: facet.label, values: list };
  });
  return { total: matched.length, page, pages, items: matched.slice((page - 1) * size, page * size).map((item) => item.row), facets };
}

/** Host values for a row: `claude-code:native`, `codex:tested`. */
export function hostValues(hosts) {
  return HOST_IDS.flatMap((id) => {
    const host = hosts.find((item) => item.host === id);
    if (!host) return [];
    return [...(host.nativePlugin ? [`${id}:native`] : []), ...(host.evidence === 'untested' ? [] : [`${id}:tested`])];
  });
}
