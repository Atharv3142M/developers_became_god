// The curated source list (catalog/sources.json) and the rules around it. Pure
// functions, so that tests need neither git nor a network.

import { visible } from '../src/evidence/findings.ts';
import { ScanError } from '../src/scanner/errors.ts';
import { compareStrings } from '../src/scanner/hash.ts';
import { parseRepository, validateRef } from '../src/scanner/input.ts';
import type { LicenseReport, SkillLicense } from '../src/scanner/license.ts';

export const CATALOG_SOURCES_VERSION = 'dbg.catalog-sources/v1';
export const CATALOG_EVIDENCE_VERSION = 'dbg.catalog-evidence/v1';

export interface Pin {
  /** Full ref name, such as `refs/heads/main`. */
  ref: string;
  commit: string;
}

export interface CuratedSource {
  repository: string;
  /** GitHub's numeric id. Null until `check-sources.ts` has read it, and no snapshot is built before that. */
  id: number | null;
  defaultBranch: string;
  /** `branch:<name>`, or `releases` for the latest GitHub release. */
  track: string;
  /** Oldest first. The last one is where the tracked ref pointed at `checked.at`. */
  pins: Pin[];
  /** The one GitHub API answer that the id, the stars and the last pin come from. `run` links to the job. */
  checked: { at: string; stars: number | null; run: string | null } | null;
  /** Set when the source must leave the catalog. Its skills are left out and it is not read. Missing means not withdrawn. */
  withdrawn?: Withdrawal | null;
}

export interface Withdrawal {
  at: string;
  /** `publisher-request`: the owner asked for it to be left out. `source-removed`: it is no longer a source DBG tracks. */
  kind: 'publisher-request' | 'source-removed';
  reason: string;
}

export const WITHDRAWAL_KINDS = ['publisher-request', 'source-removed'] as const;

export interface CuratedSources {
  schemaVersion: typeof CATALOG_SOURCES_VERSION;
  sources: CuratedSource[];
}

/** What the last build read for one source. A change in `licenseFiles` needs a new look at the license. */
export interface SourceEvidence {
  repository: string;
  id: number;
  commit: string;
  licenseFiles: Array<{ path: string; kind: 'license' | 'notice'; blob: string; spdx: string | null }>;
  listed: number;
  leftOut: Array<{ skill: string; reason: string }>;
}

/** Older pins only add version history, so a few are enough. */
export const MAX_PINS = 5;

export function parseCuratedSources(value: unknown): CuratedSources {
  const fail = (at: string, message: string): never => { throw new ScanError('invalid-input', `The curated source list is not valid: ${at} ${message}.`); };
  const list = value as CuratedSources;
  if (list?.schemaVersion !== CATALOG_SOURCES_VERSION || !Array.isArray(list.sources)) fail('it', `must be a ${CATALOG_SOURCES_VERSION} document`);
  const names = new Set<string>();
  const ids = new Set<number>();
  for (const source of list.sources) {
    if (typeof source?.repository !== 'string') fail('a source', 'has no repository');
    const { owner, name } = parseRepository(source.repository);
    const at = `${owner}/${name}`;
    if (at !== source.repository) fail(at, 'must be written as owner/name');
    if (names.has(at.toLowerCase())) fail(at, 'is listed twice');
    names.add(at.toLowerCase());
    if (source.id !== null) {
      if (!Number.isSafeInteger(source.id) || source.id < 1) fail(at, 'has an invalid id');
      if (ids.has(source.id)) fail(at, 'has the id of another source');
      ids.add(source.id);
    }
    validateRef(source.defaultBranch);
    const prefix = source.track === 'releases' ? 'refs/tags/' : source.track?.startsWith('branch:') ? `refs/heads/${validateRef(source.track.slice('branch:'.length))}` : fail(at, 'must track releases or branch:<name>');
    if (!Array.isArray(source.pins) || source.pins.length === 0 || source.pins.length > MAX_PINS) fail(at, `needs 1 to ${MAX_PINS} pins`);
    for (const pin of source.pins) {
      if (!/^[0-9a-f]{40}$/.test(pin?.commit)) fail(at, 'has a pin without a full commit SHA');
      validateRef(pin.ref);
      if (source.track === 'releases' ? !pin.ref.startsWith(prefix) : pin.ref !== prefix) fail(at, 'has a pin for a ref that it does not track');
    }
    const { checked } = source;
    if (checked !== null) {
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(checked?.at) || Number.isNaN(Date.parse(checked.at))) fail(at, 'has an invalid check time');
      if (checked.stars !== null && (!Number.isSafeInteger(checked.stars) || checked.stars < 0)) fail(at, 'has an invalid number of stars');
      if (checked.run !== null && !/^https:\/\/github\.com\/[\w./-]+$/.test(checked.run)) fail(at, 'has an invalid link to its check');
    }
    const { withdrawn } = source;
    if (withdrawn != null) {
      if (!(WITHDRAWAL_KINDS as readonly unknown[]).includes(withdrawn.kind)) fail(at, 'has an unknown kind of withdrawal');
      if (typeof withdrawn.reason !== 'string' || withdrawn.reason.trim() === '' || withdrawn.reason.length > 300) fail(at, 'needs a withdrawal reason of 1 to 300 characters');
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(withdrawn.at) || Number.isNaN(Date.parse(withdrawn.at))) fail(at, 'has an invalid withdrawal time');
    }
  }
  return list;
}

// ---- Which skills may be listed --------------------------------------------

/** Licenses that allow copying a description when their notice comes with it. */
const PERMISSIVE = new Set(['0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0', 'ISC', 'MIT', 'MIT-0', 'Unlicense']);
/** Says only that the file next to it holds the terms. */
const POINTS_TO_FILE = /^complete terms in licen[cs]e\.txt$/i;

/** Why a skill can't be listed, or null when an unmodified permissive license text covers it and nothing says otherwise. */
export function licenseProblem(skill: SkillLicense, report: LicenseReport): string | null {
  if (skill.status === 'incomplete') return 'Its license evidence could not be read completely.';
  const files = new Map(report.files.map((file) => [file.path, file]));
  const texts = skill.files.map((path) => files.get(path)).filter((file) => file?.kind === 'license');
  if (texts.length === 0) return 'No license text covers it.';
  for (const text of texts) {
    if (!text?.spdx) return `The license text ${text?.path} is not one that DBG recognizes word for word.`;
    if (!PERMISSIVE.has(text.spdx)) return `It is under ${text.spdx}, which this catalog does not list.`;
  }
  for (const { spdx, value } of skill.declarations) {
    if (spdx === null ? !POINTS_TO_FILE.test(value.trim()) : !PERMISSIVE.has(spdx)) return `It declares the license "${value}".`;
  }
  // Only a skill whose declared license and license texts agree is presented as clearly licensed.
  if (skill.status !== 'consistent') return `Its license evidence is "${skill.status}": its declared license and its license texts do not agree, so it is not listed as clearly licensed.`;
  return null;
}

/** Sources whose license files are not the ones that were looked at before. */
export function licenseChanges(before: readonly SourceEvidence[], after: readonly SourceEvidence[]): string[] {
  const known = new Map(before.map((item) => [item.id, item]));
  const key = (item: SourceEvidence) => JSON.stringify(item.licenseFiles.map(({ path, blob }) => [path, blob]));
  return after.flatMap((item) => {
    const old = known.get(item.id);
    return !old ? [`${item.repository} (new)`] : key(old) === key(item) ? [] : [item.repository];
  });
}

// ---- Copies ----------------------------------------------------------------

export const DUPLICATES_VERSION = 'dbg.catalog-duplicates/v1';

export interface DuplicateGroup {
  /** The content digest that the copies share. */
  digest: string;
  /** The copy that the site shows first. Every copy stays installable. */
  main: string;
  /** Every copy, the main one included, in sorted order. */
  copies: string[];
}

/** Skills with identical content, so that counts can say how many distinct skills there are. */
export function duplicateGroups(skills: ReadonlyArray<{ id: string; digest: string | null }>): DuplicateGroup[] {
  const byDigest = new Map<string, string[]>();
  // A skill without a digest has no content to compare, so it is never a copy.
  for (const skill of skills) if (skill.digest !== null) byDigest.set(skill.digest, [...(byDigest.get(skill.digest) ?? []), skill.id]);
  return [...byDigest.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([digest, ids]) => {
      const copies = [...ids].sort(compareStrings);
      return { digest, main: copies[0] as string, copies };
    })
    .sort((a, b) => compareStrings(a.digest, b.digest));
}

/** The counts that the site should show: `skills` is every listed skill, `distinct` counts each content once. */
export function duplicatesText(groups: readonly DuplicateGroup[], skills: number): string {
  const extra = groups.reduce((sum, group) => sum + group.copies.length - 1, 0);
  return `${JSON.stringify({ schemaVersion: DUPLICATES_VERSION, skills, distinct: skills - extra, groups }, null, 2)}\n`;
}

// ---- Notices ---------------------------------------------------------------

export interface NoticeInput {
  repository: string;
  commit: string;
  files: Array<{ path: string; kind: 'license' | 'notice'; spdx: string | null; text: string }>;
}

const MAX_NOTICE = 20_000;

/** The license notices that must travel with the descriptions in the snapshot. */
export function noticesText(sources: readonly NoticeInput[], apache: string): string {
  const lines = [
    '# Notices for the catalog data',
    '',
    'Generated by `scripts/scan-catalog.ts`. Do not edit it by hand.',
    '',
    '`catalog.json` quotes the names and descriptions of the skills in the repositories below, which keep their own licenses. Keep this file with every copy of the data. Each license text was read at the commit shown. DBG is not connected to these projects, and none of them endorses it.',
    '',
  ];
  for (const source of [...sources].sort((a, b) => compareStrings(a.repository.toLowerCase(), b.repository.toLowerCase()))) {
    lines.push(`## ${source.repository}`, '', `Source: https://github.com/${source.repository}/tree/${source.commit}`, '');
    const groups = new Map<string, { paths: string[]; spdx: string | null; text: string }>();
    for (const file of source.files) {
      const isNotice = file.kind === 'notice';
      // A third-party list is about files that the catalog does not carry, so a link is enough.
      if (isNotice && !/(^|\/)notice(\.\w+)?$/i.test(file.path)) {
        lines.push(`Its own list of third-party material: https://github.com/${source.repository}/blob/${source.commit}/${file.path.split('/').map(encodeURIComponent).join('/')}`, '');
        continue;
      }
      if (file.text.length > MAX_NOTICE) throw new ScanError('too-large', `The ${file.kind} file ${file.path} of ${source.repository} is too long to quote.`);
      const text = file.spdx === 'Apache-2.0' ? apacheHolder(file.text) : file.text;
      const key = `${file.kind} ${file.spdx} ${text}`;
      const group = groups.get(key) ?? { paths: [], spdx: file.spdx, text };
      group.paths.push(file.path);
      groups.set(key, group);
    }
    for (const { paths, spdx, text } of groups.values()) {
      const shown = `${paths.slice(0, 3).map((path) => `\`${visible(path).replaceAll('`', "'")}\``).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more with the same text` : ''}`;
      if (spdx === 'Apache-2.0') lines.push(`${shown}: Apache License 2.0. The full text is at the end.${text === '' ? ' The file names no copyright holder.' : ''}`, '');
      else lines.push(`${shown}${spdx ? `: ${spdx}` : ''}`, '');
      if (text !== '') lines.push(fenced(text), '');
    }
  }
  lines.push('## Apache License 2.0', '', fenced(apache), '');
  return lines.join('\n');
}

/** The copyright lines that a project filled in. The rest of a recognized Apache text is the same for everyone. */
function apacheHolder(text: string): string {
  return text.split('\n').map((line) => line.trim()).filter((line) => /^copyright (\(c\)|©|\d{4}|[A-Z])/i.test(line) && /^copyright .*(\d{4}|\(c\)|©)/i.test(line) && !line.includes('[')).join('\n');
}

function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = '`'.repeat(longest + 1);
  const clean = text.replaceAll('\r\n', '\n').split('\n').map((line) => visible(line).trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
  return `${fence}text\n${clean}\n${fence}`;
}
