// Which skill versions a trusted signer approved or revoked (docs/trust.md).
// The rules follow The Update Framework: a root document names the keys, each
// new root is signed by the old and the new keys, versions only go up, and
// documents expire. A revocation this machine has seen is never forgotten.

import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { acquireLock, errno, writeFileAtomic } from '../fs/durable.ts';
import { ScanError } from '../scanner/errors.ts';
import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { keyId, parseEnvelope, verifyEnvelope, type Envelope, type TrustedKeys } from './envelope.ts';

export const ROOT_SCHEMA_VERSION = 'dbg.root/v1';
export const SNAPSHOT_SCHEMA_VERSION = 'dbg.snapshot/v1';
export const TRUST_SCHEMA_VERSION = 'dbg.trust/v1';
export const ROOT_TYPE = 'application/vnd.dbg-skills.root.v1+json';
export const SNAPSHOT_TYPE = 'application/vnd.dbg-skills.snapshot.v1+json';

const MAX_BYTES = 8 * 1024 * 1024;

export interface RootDocument {
  schemaVersion: typeof ROOT_SCHEMA_VERSION;
  version: number;
  expires: string;
  /** Raw Ed25519 public keys in hex, by the SHA-256 of the key. */
  keys: Record<string, string>;
  roles: Record<'root' | 'snapshot', { keys: string[]; threshold: number }>;
}

export interface Approval {
  skill: string;
  digest: string;
}

export interface Revocation extends Approval {
  /** SHA-256 of files that are revoked wherever they appear, also in a repackaged skill. */
  files: string[];
  reason: string;
}

export interface SnapshotDocument {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  version: number;
  issued: string;
  expires: string;
  approved: Approval[];
  revoked: Revocation[];
}

export interface TrustState {
  schemaVersion: typeof TRUST_SCHEMA_VERSION;
  root: RootDocument;
  /** The latest snapshot, or null when none was accepted under the current keys. */
  snapshot: { version: number; sha256: string; issued: string; expires: string; approved: Approval[] } | null;
  /** Every revocation ever accepted here. */
  revoked: Revocation[];
}

export type Standing = 'revoked' | 'approved' | 'approval-expired' | 'not-listed';

export function defaultTrustPath(): string {
  return process.env.DBG_TRUST_FILE || join(homedir(), '.config', 'dbg-skills', 'trust.json');
}

// ---- Rules (no input or output) --------------------------------------------

/** Trusts a first root. The fingerprint has to come from somewhere other than the file. */
export function bootstrap(text: string, fingerprint: string, now: Date): TrustState {
  const envelope = typed(text, ROOT_TYPE);
  const bytes = Buffer.from(envelope.payload, 'base64');
  if (sha256Hex(bytes) !== fingerprint.toLowerCase().replace(/^sha256:/, '')) {
    throw new ScanError('integrity', 'The root does not have this fingerprint. Do not trust it. Ask its owner for the right one.');
  }
  const root = validateRoot(parse(bytes));
  verifyEnvelope(envelope, keysOf(root, 'root'));
  notExpired('root', root.expires, now);
  return { schemaVersion: TRUST_SCHEMA_VERSION, root, snapshot: null, revoked: [] };
}

/** The state after a new root or snapshot. Throws, and so changes nothing, when it is not acceptable. */
export function accept(state: TrustState, text: string, now: Date): TrustState {
  const envelope = parseEnvelope(text);
  if (envelope.payloadType === ROOT_TYPE) return acceptRoot(state, envelope, now);
  if (envelope.payloadType === SNAPSHOT_TYPE) return acceptSnapshot(state, envelope, now);
  throw new ScanError('invalid-input', 'The file is neither a root nor a snapshot.');
}

function acceptRoot(state: TrustState, envelope: Envelope, now: Date): TrustState {
  // An expired root can still be replaced, or an offline machine could never catch up.
  const root = validateRoot(parse(verifyEnvelope(envelope, keysOf(state.root, 'root'))));
  verifyEnvelope(envelope, keysOf(root, 'root'));
  if (root.version !== state.root.version + 1) throw new ScanError('conflict', `Expected root version ${state.root.version + 1}, but this is version ${root.version}. Roots are accepted one by one.`);
  notExpired('root', root.expires, now);
  // Whoever held a stolen snapshot key may have used up high version numbers, so
  // counting starts again. Not while an old key is still trusted: that would let
  // old snapshots back in.
  const before = new Set(keysOf(state.root, 'snapshot').keys);
  const replaced = !keysOf(root, 'snapshot').keys.some((key) => before.has(key));
  return { ...state, root, snapshot: replaced ? null : state.snapshot };
}

function acceptSnapshot(state: TrustState, envelope: Envelope, now: Date): TrustState {
  notExpired('root', state.root.expires, now);
  const bytes = verifyEnvelope(envelope, keysOf(state.root, 'snapshot'));
  const next = validateSnapshot(parse(bytes));
  const sha256 = sha256Hex(bytes);
  const known = state.snapshot;
  if (known && (next.version < known.version || (next.version === known.version && sha256 !== known.sha256))) {
    throw new ScanError('conflict', `Snapshot ${next.version} is older than, or differs from, snapshot ${known.version}, which this machine already accepted.`);
  }
  notExpired('snapshot', next.expires, now);
  const revoked = new Map([...state.revoked, ...next.revoked].map((item) => [JSON.stringify([item.skill, item.digest, item.files]), item]));
  return {
    ...state,
    snapshot: { version: next.version, sha256, issued: next.issued, expires: next.expires, approved: next.approved },
    revoked: [...revoked.entries()].sort(([a], [b]) => compareStrings(a, b)).map(([, item]) => item),
  };
}

/** The revocation that covers a digest or one of these files, or null. It holds after everything expired. */
export function revocationOf(state: TrustState, digest: string, files: Iterable<string>): Revocation | null {
  const present = new Set(files);
  return state.revoked.find((item) => item.digest === digest || item.files.some((file) => present.has(file))) ?? null;
}

export function standingOf(state: TrustState, skill: string, digest: string, now: Date): Standing {
  if (revocationOf(state, digest, [])) return 'revoked';
  if (!state.snapshot?.approved.some((item) => item.skill === skill && item.digest === digest)) return 'not-listed';
  return isExpired(state.snapshot.expires, now) || isExpired(state.root.expires, now) ? 'approval-expired' : 'approved';
}

// ---- Storage ----------------------------------------------------------------

/** Null when this user trusts no root. A damaged file is an error, never "no revocations". */
export async function readTrust(path = defaultTrustPath()): Promise<TrustState | null> {
  const text = await readFile(path, 'utf8').catch((error: unknown) => {
    if (errno(error) === 'ENOENT') return null;
    throw new ScanError('integrity', `Could not read ${path}, so revoked skills cannot be recognized.`);
  });
  if (text === null) return null;
  try {
    const state = JSON.parse(text) as TrustState;
    if (state?.schemaVersion !== TRUST_SCHEMA_VERSION) throw new Error('schema');
    const root = validateRoot(state.root);
    const revoked = listOf(state.revoked, isRevocation);
    const saved = state.snapshot;
    if (saved !== null && !(isVersion(saved?.version) && isHash(saved.sha256) && isTime(saved.issued) && isTime(saved.expires))) throw new Error('snapshot');
    return { schemaVersion: TRUST_SCHEMA_VERSION, root, revoked, snapshot: saved === null ? null : { ...saved, approved: listOf(saved.approved, isApproval) } };
  } catch {
    throw new ScanError('integrity', `${path} is damaged, so revoked skills cannot be recognized. Restore it, or delete it and run "dbg-skills trust init" again.`);
  }
}

/** Changes the stored state. Two updates at once cannot lose a revocation. */
export async function updateTrust(path: string, change: (state: TrustState | null) => TrustState): Promise<TrustState> {
  await mkdir(dirname(path), { recursive: true });
  const lock = await acquireLock(`${path}.lock`, 'the trust file');
  try {
    const next = change(await readTrust(path));
    await writeFileAtomic(path, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    return next;
  } finally {
    await lock.release();
  }
}

// ---- Checks -----------------------------------------------------------------

function typed(text: string, type: string): Envelope {
  const envelope = parseEnvelope(text);
  if (envelope.payloadType !== type) throw new ScanError('invalid-input', 'This signed file is not a root.');
  return envelope;
}

function parse(bytes: Uint8Array): unknown {
  if (bytes.byteLength > MAX_BYTES) throw new ScanError('too-large', 'The signed document is too large.');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ScanError('invalid-input', 'The signed document is not valid JSON.');
  }
}

function keysOf(root: RootDocument, role: 'root' | 'snapshot'): TrustedKeys {
  return { keys: root.roles[role].keys.map((id) => root.keys[id]), threshold: root.roles[role].threshold };
}

function isExpired(expires: string, now: Date): boolean {
  return now.getTime() >= Date.parse(expires);
}

function notExpired(what: string, expires: string, now: Date): void {
  if (isExpired(expires, now)) throw new ScanError('integrity', `The ${what} expired on ${expires}. Get a newer one.`);
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isVersion = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;
const isTime = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) && !Number.isNaN(Date.parse(value));
const isApproval = (value: any): value is Approval => isText(value?.skill) && typeof value.digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(value.digest);
const isRevocation = (value: any): value is Revocation => isApproval(value) && Array.isArray((value as Revocation).files) && Array.from((value as Revocation).files).every(isHash) && isText((value as Revocation).reason);

function listOf<T>(value: unknown, check: (item: unknown) => item is T): T[] {
  if (!Array.isArray(value) || !Array.from(value).every(check)) throw new ScanError('invalid-input', 'The signed document has a malformed entry.');
  return value as T[];
}

function validateRoot(value: unknown): RootDocument {
  const root = value as RootDocument;
  const roles = [root?.roles?.root, root?.roles?.snapshot];
  const ok = root?.schemaVersion === ROOT_SCHEMA_VERSION && isVersion(root.version) && isTime(root.expires)
    && typeof root.keys === 'object' && root.keys !== null
    && Object.entries(root.keys).every(([id, key]) => isHash(key) && keyId(key) === id)
    && roles.every((role) => Array.isArray(role?.keys) && new Set(role.keys).size === role.keys.length
      && Array.from(role.keys).every((id) => typeof id === 'string' && Object.hasOwn(root.keys, id))
      && isVersion(role.threshold) && role.threshold <= role.keys.length);
  if (!ok) throw new ScanError('invalid-input', `The root is not a valid ${ROOT_SCHEMA_VERSION} document.`);
  return root;
}

function validateSnapshot(value: unknown): SnapshotDocument {
  const snapshot = value as SnapshotDocument;
  if (snapshot?.schemaVersion !== SNAPSHOT_SCHEMA_VERSION || !isVersion(snapshot.version) || !isTime(snapshot.issued) || !isTime(snapshot.expires)) {
    throw new ScanError('invalid-input', `The snapshot is not a valid ${SNAPSHOT_SCHEMA_VERSION} document.`);
  }
  return { ...snapshot, approved: listOf(snapshot.approved, isApproval), revoked: listOf(snapshot.revoked, isRevocation) };
}
