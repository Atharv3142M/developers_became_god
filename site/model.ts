// Checks a `dbg.catalog/v1` snapshot and prepares it for the pages. A snapshot
// that doesn't hold together is refused as a whole, so that a site never shows
// half of one.

import { CATALOG_SCHEMA_VERSION, type Catalog, type CatalogPack, type CatalogSkill, type CatalogSource } from '../src/catalog/types.ts';
import { inspectCommand as sharedInspect, planCommand as sharedPlan } from './client/commands.js';
import { overallOf } from './client/status.js';
import { decode, hostValues, INDEX_VERSION, STATES, type IndexMeta, type IndexRow, type Row } from './client/search.js';
import { CHANGE, COVERAGE, DECISION, FRESHNESS, HOST_EVIDENCE, HOSTS, LICENSE, licenseKey, NEEDS, PROVIDERS, PROVIDER_STATE, SEVERITIES, VERSION, type ScanKey } from './client/words.js';

export class CatalogError extends Error {}

export interface Model {
  catalog: Catalog;
  sources: Map<string, CatalogSource>;
  skills: Map<string, CatalogSkill>;
  packs: Map<string, CatalogPack>;
  /** Topics by name, with the path of their page. */
  topics: Map<string, { slug: string; skills: CatalogSkill[] }>;
  meta: Omit<IndexMeta, 'chunks'>;
  index: IndexRow[];
  rows: Row[];
  rowBySlug: Map<string, Row>;
  /** Per skill id: copies of a main copy, -1 for a hidden copy. Empty when there is no distinct claim. */
  copies: ReadonlyMap<string, number>;
}

/** The skills that count as distinct: hidden duplicate copies are left out, as they are on Explore. */
export function distinctIn(model: Pick<Model, 'copies'>, skills: Iterable<CatalogSkill>): CatalogSkill[] {
  return [...skills].filter((skill) => (model.copies.get(skill.id) ?? 0) >= 0);
}

const SLUG = /^[a-z0-9._-]+(\/[a-z0-9._-]+)*$/;
const COMMIT = /^[0-9a-f]{40}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const MAX_INDEX_DESCRIPTION = 180;

function fail(message: string): never {
  throw new CatalogError(`The catalog snapshot was refused: ${message}`);
}

type Loose = Record<string, unknown>;

/** Checks the shape that the pages rely on. Unknown words would have no explanation, so they are refused too. */
/** The public security file. Its newer fields are optional: an absent field is shown as unavailable, never as zero. */
export interface SecurityFile {
  schemaVersion: string;
  snapshot: string | null;
  scanner: Record<string, string> | null;
  generatedAt: string | null;
  coverage: { listings: number; distinctSkills: number; securityComplete: { listings: number }; builtinComplete: { listings: number } } | null;
  changes: unknown;
}

/** Reads catalog/security.json. Accepts the current file and one with the newer optional fields. */
export function readSecurityFile(text: string): SecurityFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail('the security file is not valid JSON.');
  }
  const root = object(value, 'the security file');
  if (root.schemaVersion !== 'dbg.catalog-security/v1') fail('the security file has another schemaVersion.');
  if (root.entries !== undefined && !Array.isArray(root.entries)) fail('the security file entries are not a list.');
  const coverage = root.coverage === undefined || root.coverage === null ? null : object(root.coverage, 'coverage');
  if (coverage) {
    whole(coverage.listings, 'coverage.listings');
    whole(coverage.distinctSkills, 'coverage.distinctSkills');
    whole(object(coverage.securityComplete, 'coverage.securityComplete').listings, 'coverage.securityComplete.listings');
    whole(object(coverage.builtinComplete, 'coverage.builtinComplete').listings, 'coverage.builtinComplete.listings');
  }
  return {
    schemaVersion: root.schemaVersion,
    snapshot: typeof root.snapshot === 'string' ? root.snapshot : null,
    scanner: root.scanner && typeof root.scanner === 'object' ? root.scanner as Record<string, string> : null,
    generatedAt: typeof root.generatedAt === 'string' ? root.generatedAt : null,
    coverage: coverage as SecurityFile['coverage'],
    changes: root.changes ?? null,
  };
}

/** A link target, name or path from a skill's own files is shown only when it is short and plain. */
const PLAIN = /^[A-Za-z0-9._\/@-]{1,120}$/;

/**
 * Attention lines can carry text from a skill's Markdown, with no limit on its length or characters.
 * A plain, short token is kept; anything else is replaced by a fixed sentence.
 */
export function sanitizeAttention(line: string): string {
  return line
    .replace(/Link target (\S.*?) does not exist at this commit\./g, (whole, target: string) => (PLAIN.test(target) ? whole : 'A link target does not exist at this commit.'))
    .replace(/Link target (\S.*?) leaves the repository\./g, (whole, target: string) => (PLAIN.test(target) ? whole : 'A link target leaves the repository.'))
    .replace(/Shared file link (\S.*?) leaves the repository\./g, (whole, target: string) => (PLAIN.test(target) ? whole : 'A shared file link leaves the repository.'))
    .replace(/Mentions "([^"]*)" at (\S.*?) line (\d+)/g, (_whole, name: string, path: string, at: string) => {
      const safeName = PLAIN.test(name) ? name : 'a name';
      const safePath = PLAIN.test(path) ? path : 'a file';
      return `Mentions "${safeName}" at ${safePath} line ${at}`;
    });
}

export function readCatalog(text: string): Catalog {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    fail('it is not valid JSON.');
  }
  const root = object(value, 'the document');
  if (root.schemaVersion !== CATALOG_SCHEMA_VERSION) fail(`its schemaVersion is not ${CATALOG_SCHEMA_VERSION}.`);
  oneOf(root.data, ['registry', 'synthetic'], 'data');
  if (root.checked !== null) for (const key of ['oldest', 'newest']) time(object(root.checked, 'checked')[key], `checked.${key}`);
  const counts = object(root.counts, 'counts');
  for (const key of ['sources', 'skills', 'packs', 'completeScans', 'securityComplete', 'builtinComplete', 'reviewed']) whole(counts[key], `counts.${key}`);

  const sources = new Set<string>();
  const sourceSlugs = new Set<string>();
  each(root.sources, 'sources', (item, at) => {
    unique(sources, text_(item.id, `${at}.id`), `${at}.id`);
    unique(sourceSlugs, slug(item.slug, `${at}.slug`, 2), `${at}.slug`);
    for (const key of ['alias', 'url', 'tracks']) text_(item[key], `${at}.${key}`);
    if (item.stars !== null) whole(item.stars, `${at}.stars`);
    if (item.checkedAt !== null) time(item.checkedAt, `${at}.checkedAt`);
    oneOf(item.freshness, Object.keys(FRESHNESS), `${at}.freshness`);
    whole(item.skills, `${at}.skills`);
    whole(item.packs, `${at}.packs`);
    revision(item.revision, `${at}.revision`);
  });

  const skills = new Set<string>();
  const skillSlugs = new Set<string>();
  each(root.skills, 'skills', (item, at) => {
    unique(skills, text_(item.id, `${at}.id`), `${at}.id`);
    unique(skillSlugs, slug(item.slug, `${at}.slug`, 3), `${at}.slug`);
    for (const key of ['name', 'path', 'sourceUrl']) text_(item[key], `${at}.${key}`);
    if (!sources.has(item.source as string)) fail(`${at}.source is not in sources.`);
    maybe(item.description, `${at}.description`);
    maybe(item.pack, `${at}.pack`);
    for (const key of ['topics', 'scripts', 'attention']) texts(item[key], `${at}.${key}`);
    revision(item.revision, `${at}.revision`);
    oneOf(item.versionState, Object.keys(VERSION), `${at}.versionState`);
    for (const key of ['digest', 'closureDigest']) if (item[key] !== null && !DIGEST.test(String(item[key]))) fail(`${at}.${key} is not a SHA-256 digest.`);
    each(item.files, `${at}.files`, (file, where) => fileRecord(file, where));
    each(item.supportingFiles, `${at}.supportingFiles`, (file, where) => fileRecord(file, where));
    const dependency = object(item.dependency, `${at}.dependency`);
    oneOf(dependency.status, Object.keys(NEEDS), `${at}.dependency.status`);
    each(dependency.requires, `${at}.dependency.requires`, (edge, where) => ['skill', 'name', 'reason'].forEach((key) => text_(edge[key], `${where}.${key}`)));
    each(dependency.unresolved, `${at}.dependency.unresolved`, (edge, where) => {
      for (const key of ['target', 'explanation']) text_(edge[key], `${where}.${key}`);
      if (edge.at !== null) text_(object(edge.at, `${where}.at`).path, `${where}.at.path`);
    });
    each(dependency.blockers, `${at}.dependency.blockers`, (blocker, where) => {
      text_(blocker.code, `${where}.code`);
      if (blocker.message !== undefined) text_(blocker.message, `${where}.message`);
    });
    texts(dependency.conflicts, `${at}.dependency.conflicts`);
    if (dependency.recipe !== null) for (const key of ['id', 'reviewedBy']) text_(object(dependency.recipe, `${at}.dependency.recipe`)[key], `${at}.dependency.recipe.${key}`);
    if (item.license !== null) {
      const license = object(item.license, `${at}.license`);
      oneOf(license.status, Object.keys(LICENSE), `${at}.license.status`);
      texts(license.licenses, `${at}.license.licenses`);
      texts(license.files, `${at}.license.files`);
    }
    const capabilities = object(item.capabilities, `${at}.capabilities`);
    for (const key of ['mentioned', 'declared']) texts(capabilities[key], `${at}.capabilities.${key}`);
    each(item.hosts, `${at}.hosts`, (host, where) => {
      oneOf(host.host, Object.keys(HOSTS), `${where}.host`);
      oneOf(host.evidence, Object.keys(HOST_EVIDENCE), `${where}.evidence`);
      if (host.evidence !== 'untested' && host.tested === null) fail(`${where} claims a test without saying which one.`);
      if (host.tested !== null) for (const key of ['version', 'os', 'at']) text_(object(host.tested, `${where}.tested`)[key], `${where}.tested.${key}`);
    });
    each(item.security, `${at}.security`, (report, where) => {
      oneOf(report.provider, Object.keys(PROVIDERS), `${where}.provider`);
      oneOf(report.state, Object.keys(PROVIDER_STATE), `${where}.state`);
      oneOf(report.decision, Object.keys(DECISION), `${where}.decision`);
      maybe(report.providerVersion, `${where}.providerVersion`);
      texts(report.reasons, `${where}.reasons`);
      for (const severity of SEVERITIES) whole(object(report.counts, `${where}.counts`)[severity], `${where}.counts.${severity}`);
      each(report.findings, `${where}.findings`, (finding, spot) => {
        // The message is optional: readCatalog drops it, so a catalog that was read once is read again without it.
        text_(finding.rule, `${spot}.rule`);
        if (finding.message !== undefined) text_(finding.message, `${spot}.message`);
        oneOf(finding.severity, SEVERITIES, `${spot}.severity`);
      });
      whole(report.suppressed, `${where}.suppressed`);
      whole(object(report.files, `${where}.files`).total, `${where}.files.total`);
      oneOf(report.advisories, ['checked', 'not-checked', 'partial'], `${where}.advisories`);
      time(report.analyzedAt, `${where}.analyzedAt`);
      if (report.expiresAt !== null) time(report.expiresAt, `${where}.expiresAt`);
    });
    if (item.review !== null) {
      const review = object(item.review, `${at}.review`);
      oneOf(review.decision, ['approved-standalone', 'rejected'], `${at}.review.decision`);
      for (const key of ['reviewedBy', 'notes']) text_(review[key], `${at}.review.${key}`);
    }
    each(item.versions, `${at}.versions`, (version, where) => {
      if (!DIGEST.test(String(version.digest))) fail(`${where}.digest is not a SHA-256 digest.`);
      revision(version.revision, `${where}.revision`);
      if (version.changes === null) return;
      const changes = object(version.changes, `${where}.changes`);
      for (const part of ['files', 'dependencies', 'capabilities', 'scripts']) {
        for (const key of part === 'files' ? ['added', 'removed', 'changed'] : ['added', 'removed']) texts(object(changes[part], `${where}.changes.${part}`)[key], `${where}.changes.${part}.${key}`);
      }
    });
  });

  const packs = new Set<string>();
  const packSlugs = new Set<string>();
  each(root.packs, 'packs', (item, at) => {
    unique(packs, text_(item.id, `${at}.id`), `${at}.id`);
    unique(packSlugs, slug(item.slug, `${at}.slug`, 3), `${at}.slug`);
    text_(item.name, `${at}.name`);
    maybe(item.version, `${at}.version`);
    if (!sources.has(item.source as string)) fail(`${at}.source is not in sources.`);
    revision(item.revision, `${at}.revision`);
    texts(item.skills, `${at}.skills`);
    texts(item.nativePlugins, `${at}.nativePlugins`);
    texts(object(item.nativeOnly, `${at}.nativeOnly`).hooks, `${at}.nativeOnly.hooks`);
    each(item.relations, `${at}.relations`, (edge, where) => {
      for (const key of ['from', 'to']) text_(edge[key], `${where}.${key}`);
      oneOf(edge.relation, ['requires', 'recommends', 'conflicts'], `${where}.relation`);
      oneOf(edge.basis, ['observed', 'recipe'], `${where}.basis`);
    });
  });
  each(root.changes, 'changes', (item, at) => {
    whole(item.seq, `${at}.seq`);
    oneOf(item.type, Object.keys(CHANGE), `${at}.type`);
    for (const key of ['source', 'message']) text_(item[key], `${at}.${key}`);
    texts(item.skills, `${at}.skills`);
    maybe(item.commit, `${at}.commit`);
    if (item.at !== null) time(item.at, `${at}.at`);
  });

  const catalog = value as Catalog;
  const { counts: said } = catalog;
  if (said.sources !== sources.size || said.skills !== skills.size || said.packs !== packs.size) fail('its counts differ from its lists.');
  for (const [name, n] of Object.entries({ completeScans: said.completeScans, securityComplete: said.securityComplete, builtinComplete: said.builtinComplete, reviewed: said.reviewed })) if (n > skills.size) fail(`counts.${name} is larger than the number of skills.`);
  // SkillSpector messages can quote a skill's own text, and nothing on the site shows them. They are dropped here,
  // so no page, data file, search index or catalog copy can carry them.
  for (const skill of catalog.skills) {
    skill.attention = skill.attention.map(sanitizeAttention);
    for (const blocker of skill.dependency.blockers) Reflect.deleteProperty(blocker, 'message');
    for (const report of skill.security) for (const finding of report.findings) Reflect.deleteProperty(finding, 'message');
  }
  return catalog;
}

function object(value: unknown, at: string): Loose {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${at} is not an object.`);
  return value as Loose;
}
function each(value: unknown, at: string, check: (item: Loose, at: string) => void): void {
  if (!Array.isArray(value)) fail(`${at} is not a list.`);
  value.forEach((item, i) => check(object(item, `${at}[${i}]`), `${at}[${i}]`));
}
function text_(value: unknown, at: string): string {
  if (typeof value !== 'string') fail(`${at} is not text.`);
  return value;
}
function maybe(value: unknown, at: string): void {
  if (value !== null) text_(value, at);
}
function texts(value: unknown, at: string): void {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) fail(`${at} is not a list of text.`);
}
function whole(value: unknown, at: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(`${at} is not a whole number.`);
}
function time(value: unknown, at: string): void {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) || Number.isNaN(Date.parse(value))) fail(`${at} is not a UTC time.`);
}
function oneOf(value: unknown, known: readonly string[], at: string): void {
  if (typeof value !== 'string' || !known.includes(value)) fail(`${at} has a value that this site does not know.`);
}
function unique(seen: Set<string>, value: string, at: string): void {
  if (seen.has(value)) fail(`${at} is used twice.`);
  seen.add(value);
}
function slug(value: unknown, at: string, parts: number): string {
  if (typeof value !== 'string' || !SLUG.test(value)) fail(`${at} can't be used as a path.`);
  const names = value.split('/');
  if (names.length < parts || names.some((name) => /^\.+$/.test(name) || name.endsWith('.') || name === 'index.html')) fail(`${at} can't be used as a path.`);
  return value;
}
function revision(value: unknown, at: string): void {
  const item = object(value, at);
  text_(item.ref, `${at}.ref`);
  oneOf(item.refKind, ['branch', 'tag', 'commit'], `${at}.refKind`);
  if (typeof item.commit !== 'string' || !COMMIT.test(item.commit)) fail(`${at}.commit is not a full commit SHA.`);
  if (item.committedAt !== null) time(item.committedAt, `${at}.committedAt`);
  oneOf(item.coverage, Object.keys(COVERAGE), `${at}.coverage`);
  texts(item.gaps, `${at}.gaps`);
}
function fileRecord(file: Loose, at: string): void {
  text_(file.path, `${at}.path`);
  if (file.size !== null) whole(file.size, `${at}.size`);
  maybe(file.sha256, `${at}.sha256`);
}

/** The one word that describes all scans of a skill. A gap or a finding always wins over a clean report. */
export function scanKey(skill: CatalogSkill, catalog: Catalog): ScanKey {
  const reports = skill.security;
  if (reports.length === 0) return 'none';
  if (reports.some((report) => report.decision === 'blocked')) return 'blocked';
  // A report that failed or could not run means the scan is not complete, whatever the others say.
  if (reports.some((report) => report.state === 'failed' || report.state === 'unavailable')) return reports.some((report) => report.state === 'complete' || report.state === 'partial') ? 'partial' : 'failed';
  const finished = reports.filter((report) => report.state === 'complete' || report.state === 'partial');
  if (finished.length === 0) return 'failed';
  if (finished.some((report) => report.decision === 'needs-review' && SEVERITIES.some((severity) => report.counts[severity] > 0))) return 'needs-review';
  if (finished.some((report) => report.state === 'partial')) return 'partial';
  if (finished.some((report) => report.decision === 'needs-review')) return 'needs-review';
  if (finished.every((report) => isExpired(report.expiresAt, catalog))) return 'expired';
  // A listing with only the built-in checks finished is never shown as a full scan.
  return reports.some((report) => report.provider === 'skillspector' && report.state === 'complete') ? 'complete' : 'builtin';
}

/** Compared with the snapshot and not with today, so that a build gives the same pages every time. */
export function isExpired(expiresAt: string | null, catalog: Catalog): boolean {
  return expiresAt !== null && catalog.checked !== null && Date.parse(expiresAt) <= Date.parse(catalog.checked.newest);
}

/** The installer refuses scripts until a project allows them, so they stop a plan as well. */
/**
 * The one overall state of a skill: exactly one of the three. The Passport's verdict
 * and the Explore filter both use this rule, and a test keeps them equal.
 */
export function overallKey(skill: CatalogSkill, scan: string): 'no-known-blocker' | 'needs-review' | 'blocked' {
  const blocked = skill.versionState === 'removed-upstream' || scan === 'blocked' || skill.dependency.status === 'blocked';
  return overallOf({ blocked, needsReview: isHeld(skill) });
}

export function isHeld(skill: CatalogSkill): boolean {
  return skill.attention.length > 0 || skill.scripts.length > 0;
}

/** What counts as evidence when sorting. The explore page lists the same five. */
export function evidenceOf(skill: CatalogSkill): number {
  return [
    skill.revision.coverage === 'complete',
    skill.license !== null && skill.license.status === 'consistent',
    skill.security.some((report) => report.state === 'complete'),
    skill.review !== null,
    skill.hosts.some((host) => host.evidence !== 'untested'),
  ].filter(Boolean).length;
}

export function buildModel(catalog: Catalog, copies: ReadonlyMap<string, number> = new Map()): Model {
  const sources = new Map(catalog.sources.map((source) => [source.id, source]));
  const skills = new Map(catalog.skills.map((skill) => [skill.id, skill]));
  const packs = new Map(catalog.packs.map((pack) => [pack.id, pack]));

  const sameName = new Map<string, number>();
  for (const item of catalog.skills) sameName.set(`${item.source}|${item.name}`, (sameName.get(`${item.source}|${item.name}`) ?? 0) + 1);
  // The same rule as skillArgument, from the snapshot alone.
  const argumentOf = (skill: CatalogSkill) => ((sameName.get(`${skill.source}|${skill.name}`) ?? 0) > 1 && skill.path !== '' ? skill.path : skill.name);
  const names = [...new Set(catalog.skills.flatMap((skill) => skill.topics))].sort((a, b) => (a < b ? -1 : 1));
  const used = new Set<string>();
  const topics: Model['topics'] = new Map(names.map((name) => {
    const start = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'topic';
    let path = start;
    for (let i = 2; used.has(path); i += 1) path = `${start}-${i}`;
    used.add(path);
    return [name, { slug: path, skills: catalog.skills.filter((skill) => skill.topics.includes(name)) }];
  }));

  const latest = new Map<string, number>();
  for (const change of catalog.changes) for (const id of change.skills) latest.set(id, Math.max(latest.get(id) ?? 0, change.seq));

  const sourceAt = new Map(catalog.sources.map((source, at) => [source.id, at]));
  const packAt = new Map(catalog.packs.map((pack, at) => [pack.id, at]));
  const topicAt = new Map(names.map((name, at) => [name, at]));
  const needs = Object.keys(NEEDS);
  const meta: Model['meta'] = {
    version: INDEX_VERSION,
    skills: catalog.skills.length,
    sources: catalog.sources.map((source) => [source.slug, source.alias, source.stars, source.checkedAt]),
    topics: names,
    packs: catalog.packs.map((pack) => pack.name),
  };
  const index = catalog.skills.map((skill): IndexRow => {
    const source = sources.get(skill.source) as CatalogSource;
    const overall = overallKey(skill, scanKey(skill, catalog));
    const states = [
      overall === 'blocked' ? 'blocked' : overall === 'needs-review' ? 'attention' : 'plannable',
      skill.review ? 'reviewed' : 'not-reviewed',
      ...(skill.revision.coverage === 'partial' ? ['read-partly'] : []),
      ...(source.freshness === 'stale' ? ['stale'] : source.freshness === 'unknown' ? ['check-unknown'] : []),
      ...(skill.versionState === 'current' ? [] : [skill.versionState]),
    ];
    return [
      skill.slug, skill.name, shorten(skill.description), sourceAt.get(skill.source) as number, skill.topics.map((name) => topicAt.get(name) as number),
      skill.pack === null ? -1 : packAt.get(skill.pack) ?? -1, needs.indexOf(skill.dependency.status), skill.dependency.requires.length, skill.dependency.unresolved.length,
      licenseKey(skill.license), hostValues(skill.hosts), states.map((state) => STATES.indexOf(state)), scanKey(skill, catalog), latest.get(skill.id) ?? 0, evidenceOf(skill), skill.revision.commit.slice(0, 7), copies.get(skill.id) ?? 0, argumentOf(skill), skill.revision.commit,
    ];
  });
  const rows = decode({ ...meta, chunks: [] }, index);
  return { catalog, sources, skills, packs, topics, meta, index, rows, rowBySlug: new Map(rows.map((row) => [row.slug, row])), copies };
}

function shorten(text: string | null): string | null {
  if (text === null || text.length <= MAX_INDEX_DESCRIPTION) return text;
  const cut = text.slice(0, MAX_INDEX_DESCRIPTION).replace(/[\ud800-\udbff]$/, '');
  return `${cut.replace(/\s+\S*$/, '') || cut}…`;
}

/** Null when a name could mean something else to a shell. It is then left to the reader. */
export function planCommand(source: CatalogSource, commit: string, skills: string[]): string | null {
  return sharedPlan(source.alias, commit, skills);
}

/** The inspect command for a skill, the same one its page shows. */
export function inspectFor(source: CatalogSource, commit: string, argument: string): string | null {
  return sharedInspect(source.alias, commit, argument);
}

/** The name when it is unique in its repository, otherwise the folder. */
export function skillArgument(skill: CatalogSkill, model: Model): string {
  const same = model.catalog.skills.filter((item) => item.source === skill.source && item.name === skill.name);
  return same.length > 1 && skill.path !== '' ? skill.path : skill.name;
}

/** How many distinct skills the listed ones hold, from catalog/duplicates.json. */
export interface Distinct {
  listed: number;
  distinct: number;
  groups: number;
  /** Per skill id: the number of other copies for a main copy, -1 for a copy that is hidden. */
  copies: Map<string, number>;
}

/**
 * Reads catalog/duplicates.json beside the snapshot. It must belong to the same
 * snapshot: the same listed count, and every skill it names must be listed. Anything
 * else returns null, and the site then shows the listed count with no distinct claim.
 */
export function readDistinct(text: string | null, catalog: Catalog): Distinct | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const file = value as { schemaVersion?: unknown; skills?: unknown; distinct?: unknown; groups?: unknown };
  if (file.schemaVersion !== 'dbg.catalog-duplicates/v1' || !Array.isArray(file.groups)) return null;
  const listed = catalog.skills.length;
  const ids = new Set(catalog.skills.map((skill) => skill.id));
  const seen = new Set<string>();
  const copyOf = new Map<string, number>();
  let copies = 0;
  for (const group of file.groups as Array<{ main?: unknown; copies?: unknown }>) {
    if (!Array.isArray(group.copies) || typeof group.main !== 'string') return null;
    if (!group.copies.includes(group.main)) return null;
    for (const id of group.copies) {
      if (typeof id !== 'string' || !ids.has(id) || seen.has(id)) return null;
      seen.add(id);
      copies += 1;
      copyOf.set(id, id === group.main ? group.copies.length - 1 : -1);
    }
  }
  const groups = file.groups.length;
  const distinct = listed - (copies - groups);
  if (file.skills !== listed || file.distinct !== distinct) return null;
  return { listed, distinct, groups, copies: copyOf };
}
