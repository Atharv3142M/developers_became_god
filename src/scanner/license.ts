// Collects license evidence for each skill at one commit (`dbg.license/v1`,
// see docs/license-evidence.md). It reports what the publisher wrote and which
// texts were found. It gives no legal advice and approves nothing.

import { compareStrings, gitBlobSha, sha256Hex } from './hash.ts';
import { recognizeLicense } from './license-text.ts';
import { classifyManifestPath, parseJson } from './manifests.ts';
import { basename, dirname, isWithin, joinPath, unsafeModeReason, unsafePathReason } from './paths.ts';
import { scanRepository } from './scan.ts';
import { excerpt, frontmatterScalars } from './text.ts';
import {
  DEFAULT_LIMITS,
  SCANNER_NAME,
  SCANNER_VERSION,
  type ScanLimits,
  type ScanResult,
  type SourceProvider,
  type TreeEntry,
  type TreeListing,
} from './types.ts';

export const LICENSE_SCHEMA_VERSION = 'dbg.license/v1';

export const LICENSE_STATUSES = ['consistent', 'declared-only', 'multiple', 'unrecognized', 'none-found', 'incomplete'] as const;
export type LicenseStatus = (typeof LICENSE_STATUSES)[number];

export interface LicenseFile {
  path: string;
  kind: 'license' | 'notice';
  blobSha: string;
  sha256: string | null;
  size: number | null;
  /** SPDX id when the whole text is a known license, unmodified. Always null for a notice. */
  spdx: string | null;
  /** Why the file was not read, or null. */
  unread: string | null;
}

export interface LicenseDeclaration {
  path: string;
  line: number | null;
  value: string;
  /** SPDX id when the value is one the scanner knows, or null. */
  spdx: string | null;
}

export interface SkillLicense {
  id: string;
  name: string;
  path: string;
  /** Module digest from the scan. Files above the skill folder are not part of it. */
  digest: string | null;
  status: LicenseStatus;
  /** Every distinct SPDX id that a text or declaration names. */
  licenses: string[];
  declarations: LicenseDeclaration[];
  /** Paths in the top-level `files` that sit in, or in a folder above, this skill or a file it links to. */
  files: string[];
}

export interface LicenseReport {
  schemaVersion: typeof LICENSE_SCHEMA_VERSION;
  scanner: { name: string; version: string };
  source: ScanResult['source'];
  revision: ScanResult['revision'];
  coverage: { state: 'complete' | 'partial'; gaps: Array<{ code: string; path: string | null; message: string }> };
  files: LicenseFile[];
  skills: SkillLicense[];
}

export interface LicenseOptions {
  provider: SourceProvider;
  repository: string;
  ref: string;
  limits?: Partial<ScanLimits>;
}

const LICENSE_NAME = /^((licen[cs]e|copying|unlicense)([-_.].*)?|.+[-_.]licen[cs]e(\.(txt|md))?)$/i;
const NOTICE_NAME = /^(notice|third[-_]?party)([-_.].*)?$/i;
/** A folder of license texts, as the REUSE convention uses. */
const LICENSE_FOLDER = /(^|\/)licen[cs]es$/i;
const CODE_NAME = /\.(js|cjs|mjs|ts|py|sh|rb|go|rs|java|json|ya?ml|html|css|png|svg)$/i;

export const KNOWN_IDS = [
  '0BSD', 'AGPL-3.0-only', 'AGPL-3.0-or-later', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'BSL-1.0', 'CC-BY-4.0',
  'CC-BY-SA-4.0', 'CC0-1.0', 'EPL-2.0', 'GPL-2.0-only', 'GPL-2.0-or-later', 'GPL-3.0-only', 'GPL-3.0-or-later', 'ISC',
  'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0-only', 'LGPL-3.0-or-later', 'MIT', 'MIT-0', 'MPL-2.0', 'Unlicense', 'Zlib',
];
const DECLARED = new Map(KNOWN_IDS.map((id) => [id.toLowerCase(), id]));
for (const name of ['mit license', 'the mit license']) DECLARED.set(name, 'MIT');
for (const name of ['apache 2.0', 'apache license 2.0', 'apache license, version 2.0']) DECLARED.set(name, 'Apache-2.0');

export async function collectLicenseEvidence(options: LicenseOptions): Promise<LicenseReport> {
  const provider = remembering(options.provider);
  const scan = await scanRepository({ ...options, provider });
  return licenseEvidence(scan, provider.tree(), provider, { limits: options.limits });
}

/**
 * The same evidence for a scan already made. `tree` is the listing that scan
 * read. `only` limits the report to some skills, so fewer files are read.
 */
export async function licenseEvidence(
  scan: ScanResult,
  tree: TreeListing,
  provider: SourceProvider,
  options: { limits?: Partial<ScanLimits>; only?: ReadonlySet<string> } = {},
): Promise<LicenseReport> {
  const limits: ScanLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const reported = scan.modules.filter((module) => options.only?.has(module.id) ?? true);
  const [owner, name] = scan.source.alias.split('/');
  const entries = tree.entries.slice(0, limits.maxTreeEntries);
  const blobs = new Map(entries.map((entry) => [entry.path, entry]));
  const gaps = [...scan.coverage.gaps];
  let reads = 0;
  let bytesRead = 0;

  const read = async (entry: TreeEntry): Promise<Uint8Array | string> => {
    const unsafe = unsafePathReason(entry.path, limits.maxPathLength) ?? unsafeModeReason(entry);
    if (unsafe) return unsafe;
    if (entry.size !== null && entry.size > limits.maxFileBytes) return `larger than ${limits.maxFileBytes} bytes`;
    if (reads >= limits.maxFilesRead || bytesRead + (entry.size ?? 0) > limits.maxTotalBytes) return 'read limit reached';
    const bytes = await provider.readBlob({ owner, name }, scan.revision.commit, entry, limits.maxFileBytes);
    reads += 1;
    bytesRead += bytes.byteLength;
    if (bytes.byteLength > limits.maxFileBytes) return `larger than ${limits.maxFileBytes} bytes`;
    return gitBlobSha(bytes) === entry.sha ? bytes : 'bytes did not match the tree blob id';
  };
  const readText = async (path: string): Promise<string | null> => {
    const entry = blobs.get(path);
    const bytes = entry ? await read(entry) : 'not in the tree';
    if (typeof bytes !== 'string') return new TextDecoder().decode(bytes);
    if (!gaps.some((gap) => gap.path === path)) gaps.push({ code: 'unread-file', path, message: `Not read: ${bytes}.` });
    return null;
  };

  // Folders whose license files can say something about a skill: its own, those
  // of files it links to, and every folder above them.
  const above = (path: string): string[] => (path === '' ? [''] : [path, ...above(dirname(path))]);
  const reach = new Map(reported.map((module) => [
    module.id,
    new Set([module.path, ...module.sharedFiles.map((file) => dirname(file.path))].flatMap(above)),
  ]));
  // The scan gives a nested skill its own record, so its files are not the outer skill's.
  const insideSkill = (path: string) => scan.modules
    .filter((module) => isWithin(path, module.path))
    .sort((a, b) => b.path.length - a.path.length)[0];

  const files: LicenseFile[] = [];
  const filesOf = new Map<string, string[]>(reported.map((module) => [module.id, []]));
  for (const entry of [...blobs.values()].filter((item) => item.type !== 'tree').sort((a, b) => compareStrings(a.path, b.path))) {
    const file = basename(entry.path);
    const collected = LICENSE_FOLDER.test(dirname(entry.path));
    if (CODE_NAME.test(file)) continue;
    const kind = NOTICE_NAME.test(file) ? 'notice' : collected || LICENSE_NAME.test(file) ? 'license' : null;
    if (!kind) continue;
    const folder = collected ? dirname(dirname(entry.path)) : dirname(entry.path);
    const inside = insideSkill(entry.path);
    const skills = reported.filter((module) => module === inside || reach.get(module.id)?.has(folder));
    if (skills.length === 0) continue;
    for (const skill of skills) filesOf.get(skill.id)?.push(entry.path);
    const bytes = await read(entry);
    const unread = typeof bytes === 'string' ? bytes : null;
    if (unread) gaps.push({ code: 'unread-license-file', path: entry.path, message: `Not read: ${unread}.` });
    files.push({
      path: entry.path,
      kind,
      blobSha: entry.sha,
      sha256: typeof bytes === 'string' ? null : sha256Hex(bytes),
      size: entry.size ?? (typeof bytes === 'string' ? null : bytes.byteLength),
      spdx: typeof bytes === 'string' || kind === 'notice' ? null : recognizeLicense(new TextDecoder().decode(bytes)),
      unread,
    });
  }

  const manifestDeclarations = new Map<string, LicenseDeclaration[]>();
  const unreadManifests = new Set<string>();
  for (const manifest of scan.manifests) {
    if (!reported.some((module) => module.package === manifest.package)) continue;
    if (!manifest.path.endsWith('.json') || classifyManifestPath(manifest.path)?.kind === 'marketplace') continue;
    const text = await readText(manifest.path);
    if (text === null) unreadManifests.add(manifest.package);
    const data = text === null ? null : parseJson(text);
    const value = typeof data === 'object' && data !== null ? (data as Record<string, unknown>).license : undefined;
    if (typeof value !== 'string' || value.trim() === '') continue;
    const list = manifestDeclarations.get(manifest.package) ?? [];
    list.push(declaration(manifest.path, null, value));
    manifestDeclarations.set(manifest.package, list);
  }

  const byPath = new Map(files.map((file) => [file.path, file]));
  const skills: SkillLicense[] = [];
  for (const module of reported) {
    const skillPath = joinPath(module.path, 'SKILL.md');
    const text = await readText(skillPath);
    const own = text === null ? undefined : frontmatterScalars(text).values.get('license');
    const declarations = [...(own ? [declaration(skillPath, own.line, own.value)] : []), ...(manifestDeclarations.get(module.package) ?? [])];
    const paths = filesOf.get(module.id) ?? [];
    const texts = paths.map((path) => byPath.get(path) as LicenseFile).filter((file) => file.kind === 'license');
    const licenses = [...new Set([...texts, ...declarations].flatMap((item) => (item.spdx ? [item.spdx] : [])))].sort(compareStrings);
    const unread = tree.truncated || entries.length < tree.entries.length || text === null || unreadManifests.has(module.package)
      || texts.some((file) => file.unread !== null) || module.closureGaps.length > 0;
    skills.push({
      id: module.id,
      name: module.name,
      path: module.path,
      digest: module.digest,
      status: unread ? 'incomplete' : statusOf(texts, declarations, licenses),
      licenses,
      declarations,
      files: paths,
    });
  }

  return {
    schemaVersion: LICENSE_SCHEMA_VERSION,
    scanner: { name: SCANNER_NAME, version: SCANNER_VERSION },
    source: scan.source,
    revision: scan.revision,
    coverage: {
      state: gaps.length > 0 ? 'partial' : 'complete',
      gaps: gaps.sort((a, b) => compareStrings(`${a.path ?? ''}\0${a.code}`, `${b.path ?? ''}\0${b.code}`)),
    },
    files,
    skills,
  };
}

function statusOf(texts: LicenseFile[], declarations: LicenseDeclaration[], licenses: string[]): LicenseStatus {
  if (texts.length + declarations.length === 0) return 'none-found';
  if (licenses.length > 1) return 'multiple';
  if ([...texts, ...declarations].some((item) => item.spdx === null)) return 'unrecognized';
  return texts.length > 0 ? 'consistent' : 'declared-only';
}

function declaration(path: string, line: number | null, value: string): LicenseDeclaration {
  return { path, line, value: excerpt(value), spdx: DECLARED.get(value.trim().toLowerCase()) ?? null };
}

/** Keeps the tree and blobs of one scan, so nothing is downloaded twice. */
export function remembering(provider: SourceProvider): SourceProvider & { tree(): TreeListing } {
  let listing: TreeListing | null = null;
  const blobs = new Map<string, Uint8Array>();
  return {
    name: provider.name,
    getRepository: (repo) => provider.getRepository(repo),
    resolveRef: (repo, ref) => provider.resolveRef(repo, ref),
    getTree: async (repo, resolved) => (listing = await provider.getTree(repo, resolved)),
    readBlob: async (repo, commit, entry, maxBytes) => {
      const known = blobs.get(entry.path);
      if (known) return known;
      const bytes = await provider.readBlob(repo, commit, entry, maxBytes);
      blobs.set(entry.path, bytes);
      return bytes;
    },
    tree: () => listing as TreeListing,
  };
}
