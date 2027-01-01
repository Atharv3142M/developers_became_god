// Strict check of a `dbg.catalog/v1` snapshot. A field that is missing, extra,
// too long or that points at nothing refuses the whole document, so a damaged
// snapshot never replaces a good one.

import { GENERAL_TARGET, plainValue, publicSentence } from './public-text.ts';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { visible } from '../evidence/findings.ts';
import { writeFileAtomic } from '../fs/durable.ts';
import { DEPENDENCY_STATUSES } from '../registry/query.ts';
import { ScanError } from '../scanner/errors.ts';
import { compareStrings } from '../scanner/hash.ts';
import { KNOWN_IDS, LICENSE_STATUSES } from '../scanner/license.ts';
import { SEVERITIES } from '../security/types.ts';
import { TOPIC_NAMES } from './topics.ts';
import { CATALOG_SCHEMA_VERSION, type Catalog } from './types.ts';

/** Most characters or items of each kind. The exporter cuts text and lists to these. */
export const LIMITS = {
  name: 200,
  text: 500,
  path: 2_000,
  id: 2_100,
  attention: 20,
  findings: 200,
  changes: 200,
  changeSkills: 100,
  list: 100_000,
  bytes: 256 * 1024 * 1024,
};

type Check = (value: unknown, at: string) => void;

function fail(at: string, expected: string): never {
  throw new ScanError(
    'invalid-input',
    `The catalog is not a valid ${CATALOG_SCHEMA_VERSION} document: ${visible(at).slice(0, 300)} must be ${expected}.`,
  );
}

const text =
  (max: number): Check =>
  (value, at) => {
    if (typeof value !== 'string' || value.length > max) fail(at, `text of at most ${max} characters`);
    if (visible(value) !== value || /\p{Surrogate}/u.test(value)) fail(at, 'text without invisible characters');
  };
const filled =
  (max: number): Check =>
  (value, at) => {
    text(max)(value, at);
    if (value === '') fail(at, 'filled in');
  };
const matching =
  (pattern: RegExp, expected: string): Check =>
  (value, at) => {
    if (typeof value !== 'string' || !pattern.test(value)) fail(at, expected);
  };
const oneOf =
  (allowed: readonly string[]): Check =>
  (value, at) => {
    if (!allowed.includes(value as string)) fail(at, `one of ${allowed.join(', ')}`);
  };
const flag: Check = (value, at) => {
  if (typeof value !== 'boolean') fail(at, 'true or false');
};
const count: Check = (value, at) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(at, 'a whole number, zero or more');
};
const orNull =
  (check: Check): Check =>
  (value, at) => {
    if (value !== null) check(value, at);
  };
const list =
  (check: Check, max = LIMITS.list): Check =>
  (value, at) => {
    if (!Array.isArray(value) || value.length > max) fail(at, `a list of at most ${max}`);
    for (let index = 0; index < value.length; index += 1) check(value[index], `${at}[${index}]`);
  };
const record =
  (fields: Record<string, Check>): Check =>
  (value, at) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(at || 'it', 'an object');
    for (const key of Object.keys(value))
      if (!Object.hasOwn(fields, key))
        fail(at ? `${at}.${key}` : key, 'left out, because this version does not know it');
    for (const [key, check] of Object.entries(fields))
      check(Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined, at ? `${at}.${key}` : key);
  };

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/;
const time: Check = (value, at) => {
  if (typeof value !== 'string' || !TIME.test(value) || Number.isNaN(Date.parse(value)))
    fail(at, 'a UTC time such as 2026-01-31T08:00:00Z');
};
const digest = matching(/^sha256:[0-9a-f]{64}$/, 'sha256:<64 hex digits>');
const sha256 = matching(/^[0-9a-f]{64}$/, '64 hex digits');
const id = filled(LIMITS.id);
const path = text(LIMITS.path);
const shortText = text(LIMITS.text);
/** A sentence the catalog may publish: a fixed sentence, or a template with plain values. */
const publicSentenceCheck: Check = (value, at) => {
  text(LIMITS.text)(value, at);
  if (publicSentence(value as string) !== value) fail(at, 'a fixed sentence, or a template with plain values');
};
/** A link target or name the catalog may publish: plain, or the general reference text. */
const publicTargetCheck: Check = (value, at) => {
  if (value !== GENERAL_TARGET && (typeof value !== 'string' || plainValue(value) === null))
    fail(at, 'a plain value of letters, digits and . _ @ + / - with no spaces, at most 200 characters');
};
const slug = matching(
  /^[a-z0-9._-]{1,200}(\/[a-z0-9._-]{1,200}){1,60}$/,
  'a lower-case path of letters, digits, dots, dashes and underscores',
);
const sourceId = matching(/^github:[1-9]\d{0,15}$/, 'github:<repository id>');
const alias = matching(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/, 'owner/repo');
const changedLists = record({ added: list(path), removed: list(path) });

const revision = record({
  ref: filled(300),
  refKind: oneOf(['branch', 'tag', 'commit']),
  commit: matching(/^[0-9a-f]{40}$/, 'a full commit SHA'),
  committedAt: orNull(time),
  coverage: oneOf(['complete', 'partial']),
  gaps: list(shortText),
});
const file = { path, size: orNull(count), sha256: orNull(sha256) };
const severities = record(Object.fromEntries(SEVERITIES.map((name) => [name, count])));

const CATALOG = record({
  schemaVersion: oneOf([CATALOG_SCHEMA_VERSION]),
  data: oneOf(['registry', 'synthetic']),
  checked: orNull(record({ oldest: time, newest: time })),
  counts: record({
    sources: count,
    skills: count,
    packs: count,
    completeScans: count,
    securityComplete: count,
    builtinComplete: count,
    reviewed: count,
  }),
  sources: list(
    record({
      id: sourceId,
      alias,
      url: matching(/^https:\/\/github\.com\//, 'an https://github.com link'),
      slug,
      stars: orNull(count),
      tracks: filled(300),
      revision,
      checkedAt: orNull(time),
      freshness: oneOf(['fresh', 'stale', 'unknown']),
      skills: count,
      packs: count,
    }),
  ),
  skills: list(
    record({
      id,
      slug,
      name: filled(LIMITS.name),
      description: orNull(shortText),
      source: sourceId,
      path,
      sourceUrl: matching(/^https:\/\/github\.com\//, 'an https://github.com link'),
      pack: orNull(id),
      topics: list(oneOf(TOPIC_NAMES)),
      revision,
      versionState: oneOf(['current', 'not-current', 'removed-upstream']),
      digest: orNull(digest),
      closureDigest: orNull(digest),
      files: list(record({ ...file, executable: flag })),
      supportingFiles: list(record(file)),
      dependency: record({
        status: oneOf(DEPENDENCY_STATUSES),
        requires: list(record({ skill: id, name: filled(LIMITS.name), reason: shortText })),
        unresolved: list(
          record({
            target: publicTargetCheck,
            explanation: publicSentenceCheck,
            at: orNull(record({ path, line: count })),
          }),
        ),
        blockers: list(record({ code: filled(100), message: publicSentenceCheck })),
        conflicts: list(id),
        recipe: orNull(record({ id: filled(LIMITS.name), reviewedBy: filled(LIMITS.name) })),
      }),
      license: orNull(record({ status: oneOf(LICENSE_STATUSES), licenses: list(oneOf(KNOWN_IDS)), files: list(path) })),
      scripts: list(path),
      capabilities: record({ mentioned: list(filled(LIMITS.name)), declared: list(filled(LIMITS.name)) }),
      hosts: list(
        record({
          host: oneOf(['claude-code', 'codex']),
          evidence: oneOf(['untested', 'listed', 'ran']),
          tested: orNull(record({ version: filled(100), os: filled(100), at: time })),
          nativePlugin: flag,
        }),
      ),
      security: list(
        record({
          provider: oneOf(['dbg-static', 'skillspector']),
          providerVersion: orNull(filled(100)),
          state: oneOf(['complete', 'partial', 'failed', 'unavailable']),
          decision: oneOf(['blocked', 'needs-review', 'no-blocking-findings']),
          reasons: list(shortText),
          counts: severities,
          findings: list(
            record({
              rule: filled(LIMITS.name),
              category: orNull(shortText),
              severity: oneOf(SEVERITIES),
              path: orNull(path),
              line: orNull(count),
              message: shortText,
            }),
            LIMITS.findings,
          ),
          suppressed: count,
          files: record({ analyzed: orNull(count), total: count }),
          advisories: oneOf(['checked', 'not-checked', 'partial']),
          analyzedAt: time,
          expiresAt: orNull(time),
        }),
      ),
      review: orNull(
        record({
          decision: oneOf(['approved-standalone', 'rejected']),
          reviewedBy: filled(LIMITS.name),
          notes: shortText,
        }),
      ),
      attention: list(publicSentenceCheck, LIMITS.attention),
      versions: list(
        record({
          digest,
          revision,
          current: flag,
          changes: orNull(
            record({
              files: record({ added: list(path), removed: list(path), changed: list(path) }),
              dependencies: changedLists,
              capabilities: changedLists,
              scripts: changedLists,
            }),
          ),
        }),
      ),
    }),
  ),
  packs: list(
    record({
      id,
      slug,
      name: filled(LIMITS.name),
      version: orNull(shortText),
      source: sourceId,
      revision,
      skills: list(id),
      nativePlugins: list(filled(100)),
      nativeOnly: record({ hooks: list(path), mcpServers: flag, commands: flag, agents: flag }),
      dependencyCounts: record(Object.fromEntries(DEPENDENCY_STATUSES.map((name) => [name, count]))),
      relations: list(
        record({
          from: id,
          to: id,
          relation: oneOf(['requires', 'recommends', 'conflicts']),
          basis: oneOf(['observed', 'recipe']),
        }),
      ),
    }),
  ),
  changes: list(
    record({
      seq: count,
      type: oneOf(['source-added', 'version-changed', 'skill-added', 'skill-removed', 'held', 'reviewed', 'withdrawn']),
      source: sourceId,
      skills: list(id, LIMITS.changeSkills),
      commit: orNull(matching(/^[0-9a-f]{40}$/, 'a full commit SHA')),
      at: orNull(time),
      message: filled(LIMITS.text),
    }),
    LIMITS.changes,
  ),
});

/** Returns the snapshot when every part of it holds together. Throws `invalid-input` otherwise. */
export function validateCatalog(value: unknown): Catalog {
  CATALOG(value, '');
  const catalog = value as Catalog;
  const sources = index(catalog.sources, 'source');
  const skills = index(catalog.skills, 'skill');
  const packs = index(catalog.packs, 'pack');
  const hasSkill = (key: string, at: string) => {
    if (!skills.has(key)) fail(at, 'a skill in this catalog');
  };

  for (const source of catalog.sources) {
    const at = `source ${source.alias}`;
    if (source.url !== `https://github.com/${source.alias}`) fail(`the link of ${at}`, 'its GitHub page');
    if (source.freshness !== 'unknown' && source.checkedAt === null)
      fail(`the freshness of ${at}`, 'unknown, because no check is recorded');
    if (source.freshness === 'fresh' && source.revision.coverage === 'partial')
      fail(`the freshness of ${at}`, 'other than fresh, because its scan is partial');
  }
  for (const item of [...catalog.sources, ...catalog.skills, ...catalog.packs]) {
    if ((item.revision.coverage === 'partial') !== item.revision.gaps.length > 0)
      fail(`the gaps of ${item.slug}`, 'given for a partial scan, and only for one');
  }
  for (const skill of catalog.skills) {
    const at = `skill ${skill.slug}`;
    const source = sources.get(skill.source);
    if (!source) fail(`the source of ${at}`, 'a source in this catalog');
    if (!skill.id.startsWith(`${skill.source}:`)) fail(`the id of ${at}`, 'one from its own source');
    if (!skill.slug.startsWith(`${source.slug}/`)) fail(`the slug of ${at}`, 'under the slug of its source');
    if (!skill.sourceUrl.startsWith(`${source.url}/tree/${skill.revision.commit}`))
      fail(`the link of ${at}`, 'its folder at the shown commit');
    if (skill.versionState === 'current' && skill.revision.coverage !== 'complete')
      fail(`the version state of ${at}`, 'other than current, because its scan is partial');
    if (skill.pack !== null && !packs.get(skill.pack)?.skills.includes(skill.id))
      fail(`the pack of ${at}`, 'a pack in this catalog that lists the skill');
    for (const item of skill.dependency.requires) hasSkill(item.skill, `a required skill of ${at}`);
    for (const item of skill.dependency.conflicts) hasSkill(item, `a conflict of ${at}`);
    if (
      skill.dependency.status !== 'standalone' &&
      skill.dependency.status !== 'needs-siblings' &&
      skill.attention.length === 0
    )
      fail(`the attention list of ${at}`, 'filled in');
    const current = skill.versions.filter((version) => version.current);
    const expected = skill.versionState === 'current' && skill.digest !== null ? [skill.digest] : [];
    if (current.map((version) => version.digest).join() !== expected.join())
      fail(`the current version of ${at}`, 'the shown one');
    if (skill.versions.some((version, position) => (version.changes === null) !== (position === 0)))
      fail(`the versions of ${at}`, 'compared with the one before, except the first');
    if (new Set(skill.security.map((item) => item.provider)).size !== skill.security.length)
      fail(`the security reports of ${at}`, 'one for each provider');
  }
  for (const pack of catalog.packs) {
    const at = `pack ${pack.slug}`;
    const source = sources.get(pack.source);
    if (!source) fail(`the source of ${at}`, 'a source in this catalog');
    if (!pack.slug.startsWith(`${source.slug}/`)) fail(`the slug of ${at}`, 'under the slug of its source');
    for (const item of pack.skills) hasSkill(item, `a skill of ${at}`);
    for (const item of pack.relations) for (const end of [item.from, item.to]) hasSkill(end, `a relation of ${at}`);
    if (Object.values(pack.dependencyCounts).reduce((sum, value) => sum + value, 0) !== pack.skills.length)
      fail(`the counts of ${at}`, 'the number of its skills');
  }
  catalog.changes.forEach((change, position) => {
    // A withdrawn source is named only by its number.
    if (change.type !== 'withdrawn' && !sources.has(change.source))
      fail(`the source of change ${change.seq}`, 'a source in this catalog');
    if (change.type === 'withdrawn' && change.skills.length > 0)
      fail(`change ${change.seq}`, 'without the skills of the withdrawn source');
    for (const item of change.skills) hasSkill(item, `a skill of change ${change.seq}`);
    if (position > 0 && change.seq > catalog.changes[position - 1].seq) fail('changes', 'newest first');
  });

  const bySource = new Map(catalog.sources.map((source) => [source.id, { skills: 0, packs: 0 }]));
  for (const skill of catalog.skills) (bySource.get(skill.source) as { skills: number }).skills += 1;
  for (const pack of catalog.packs) (bySource.get(pack.source) as { packs: number }).packs += 1;
  for (const source of catalog.sources) {
    const real = bySource.get(source.id);
    if (real?.skills !== source.skills || real.packs !== source.packs)
      fail(`the counts of source ${source.alias}`, 'the number of its skills and packs');
  }
  for (const [key, value] of Object.entries(countsOf(catalog))) {
    if (catalog.counts[key as keyof Catalog['counts']] !== value) fail(`counts.${key}`, String(value));
  }
  if (JSON.stringify(catalog.checked) !== JSON.stringify(checkedOf(catalog)))
    fail('checked', 'the oldest and newest check of its sources');
  return catalog;
}

function index<T extends { id: string; slug: string }>(items: T[], what: string): Map<string, T> {
  const byId = new Map<string, T>();
  const slugs = new Set<string>();
  for (const item of items) {
    if (byId.has(item.id)) fail(`${what} ${item.id}`, 'listed once');
    if (slugs.has(item.slug)) fail(`the slug ${item.slug}`, `used by one ${what}`);
    byId.set(item.id, item);
    slugs.add(item.slug);
  }
  if (items.some((item, position) => position > 0 && compareStrings(items[position - 1].slug, item.slug) > 0))
    fail(`the ${what} list`, 'in the order of the slugs');
  return byId;
}

export function countsOf(catalog: Pick<Catalog, 'sources' | 'skills' | 'packs'>): Catalog['counts'] {
  const { sources, skills, packs } = catalog;
  return {
    sources: sources.length,
    skills: skills.length,
    packs: packs.length,
    completeScans: skills.filter((skill) => skill.revision.coverage === 'complete').length,
    securityComplete: skills.filter((skill) =>
      skill.security.some((report) => report.provider === 'skillspector' && report.state === 'complete'),
    ).length,
    builtinComplete: skills.filter((skill) =>
      skill.security.some((report) => report.provider === 'dbg-static' && report.state === 'complete'),
    ).length,
    reviewed: skills.filter((skill) => skill.review !== null).length,
  };
}

export function checkedOf(catalog: Pick<Catalog, 'sources'>): Catalog['checked'] {
  const times = catalog.sources
    .flatMap((source) => (source.checkedAt ? [source.checkedAt] : []))
    .sort((a, b) => Date.parse(a) - Date.parse(b) || compareStrings(a, b));
  return times.length === 0 ? null : { oldest: times[0], newest: times[times.length - 1] };
}

/** Compact, with one source, skill, pack or change on each line, so that two snapshots can be compared. */
export function serializeCatalog(catalog: Catalog): string {
  const lines = (items: unknown[]) =>
    items.length === 0 ? '[]' : `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
  const parts = Object.entries(catalog).map(
    ([key, value]) => `${JSON.stringify(key)}:${Array.isArray(value) ? lines(value) : JSON.stringify(value)}`,
  );
  return `{\n${parts.join(',\n')}\n}\n`;
}

export function parseCatalog(json: string): Catalog {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new ScanError('invalid-input', 'The catalog file is not valid JSON.');
  }
  return validateCatalog(value);
}

export async function readCatalog(file: string): Promise<Catalog> {
  const bytes = await readFile(file);
  if (bytes.byteLength > LIMITS.bytes)
    throw new ScanError('too-large', 'The catalog file is larger than the read limit.');
  return parseCatalog(bytes.toString('utf8'));
}

/** Replaces `file` in one step, and only with a valid snapshot. After any failure the old file is still there. */
export async function writeCatalog(file: string, catalog: Catalog): Promise<string> {
  const json = serializeCatalog(catalog);
  parseCatalog(json);
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, json);
  return json;
}
