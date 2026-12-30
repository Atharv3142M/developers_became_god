// Checks a dbg.scan/v1 document before the registry stores it. The ledger is
// append-only, so a damaged scan that got in would break the catalog for good.
// Unknown extra fields are left alone.

import { ScanError } from '../scanner/errors.ts';
import { SCAN_SCHEMA_VERSION, type ScanResult } from '../scanner/types.ts';

type Check = (value: unknown, at: string) => void;

function fail(at: string, expected: string): never {
  throw new ScanError('invalid-input', `The scan is not a valid ${SCAN_SCHEMA_VERSION} document: ${at} must be ${expected}.`);
}

const text: Check = (value, at) => { if (typeof value !== 'string') fail(at, 'text'); };
const flag: Check = (value, at) => { if (typeof value !== 'boolean') fail(at, 'true or false'); };
const count: Check = (value, at) => { if (!Number.isSafeInteger(value) || (value as number) < 0) fail(at, 'a whole number, zero or more'); };
const matching = (pattern: RegExp, expected: string): Check => (value, at) => { if (typeof value !== 'string' || !pattern.test(value)) fail(at, expected); };
const oneOf = (...allowed: string[]): Check => (value, at) => { if (!allowed.includes(value as string)) fail(at, `one of ${allowed.join(', ')}`); };
const orNull = (check: Check): Check => (value, at) => { if (value !== null) check(value, at); };
const list = (check: Check): Check => (value, at) => {
  if (!Array.isArray(value)) fail(at, 'a list');
  for (let index = 0; index < value.length; index += 1) check(value[index], `${at}[${index}]`);
};
const record = (fields: Record<string, Check>): Check => (value, at) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(at, 'an object');
  for (const [key, check] of Object.entries(fields)) check(Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined, at === '' ? key : `${at}.${key}`);
};

const commit = matching(/^[0-9a-f]{40}$/, 'a full commit SHA');
const digest = matching(/^sha256:[0-9a-f]{64}$/, 'sha256:<64 hex digits>');
const evidence = record({ path: text, line: count, excerpt: text });
const issue = record({ code: text, path: orNull(text), message: text });
const file = record({ path: text, blobSha: text, sha256: orNull(text), size: orNull(count), executable: flag });

const SCAN = record({
  scanner: record({ name: text, version: text }),
  source: record({ id: text, provider: text, repositoryId: count, alias: text, url: text, defaultBranch: text }),
  revision: record({ requestedRef: text, refKind: oneOf('branch', 'tag', 'commit'), qualifiedRef: orNull(text), commit, tree: text, committedAt: orNull(text) }),
  coverage: record({ state: oneOf('complete', 'partial'), gaps: list(issue) }),
  recipe: orNull(record({ id: text, reviewedBy: text })),
  packages: list(record({ id: text, kind: oneOf('pack', 'standalone-skill'), path: text, name: text, version: orNull(text), modules: list(text), manifests: list(text), hooks: list(text) })),
  modules: list(record({
    id: text, name: text, path: text, package: text, discovery: text, description: orNull(text), status: oneOf('indexed', 'blocked'), digest: orNull(digest),
    files: list(file), sharedFiles: list(file), closureGaps: list(text),
    references: list(record({ from: text, line: count, raw: text, status: text, module: orNull(text) })),
    capabilityHints: list(record({ capability: text, evidence: list(evidence) })),
    capabilities: list(text), executables: list(text), issues: list(issue),
  })),
  manifests: list(record({ path: text, format: text, host: orNull(text), package: text, version: orNull(text) })),
  hooks: list(record({ path: text, package: text, events: list(text), scope: orNull(text) })),
  dependencies: list(record({
    id: text, from: text, to: orNull(text), targetName: text, relation: oneOf('references', 'requires', 'recommends', 'conflicts'),
    status: oneOf('unresolved', 'resolved', 'broken'), basis: oneOf('observed', 'recipe'), targetFound: orNull(flag), evidence: list(evidence),
  })),
  distribution: list(record({
    target: oneOf('module', 'native-plugin'), package: text, host: orNull(text), versionOwner: text,
    components: record({ hooks: list(text), mcpServers: flag }),
  })),
});

/** Returns the scan when the registry can store and show all of it. Throws `invalid-input` otherwise. */
export function validateScan(value: unknown): ScanResult {
  const scan = value as ScanResult;
  if (scan?.schemaVersion !== SCAN_SCHEMA_VERSION) throw new ScanError('invalid-input', `Scans must use schema ${SCAN_SCHEMA_VERSION}.`);
  SCAN(scan, '');

  const ids = new Set<string>();
  for (const { id } of scan.modules) {
    if (ids.has(id)) fail(`module ${id}`, 'listed once');
    ids.add(id);
  }
  const known = (id: string, at: string) => { if (!ids.has(id)) fail(at, 'a module in this scan'); };
  for (const pack of scan.packages) for (const id of pack.modules) known(id, `a module of package ${pack.id}`);
  for (const edge of scan.dependencies) {
    known(edge.from, `the start of dependency ${edge.id}`);
    if (edge.to !== null) known(edge.to, `the target of dependency ${edge.id}`);
  }
  return scan;
}
