import { createHash } from 'node:crypto';

/** Git object id of a blob: sha1("blob <size>\0" + bytes). */
export function gitBlobSha(bytes: Uint8Array): string {
  const hash = createHash('sha1');
  hash.update(`blob ${bytes.byteLength}\0`);
  hash.update(bytes);
  return hash.digest('hex');
}

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Digest of a set of files keyed by a path relative to some root. Sorting
 * keeps it independent of discovery order.
 */
export function listingDigest(files: Array<{ path: string; sha256: string | null }>): string | null {
  if (files.some((file) => file.sha256 === null)) return null;
  const lines = files
    .map((file) => `${file.path}\0${file.sha256}\n`)
    .sort(compareStrings);
  return `sha256:${sha256Hex(lines.join(''))}`;
}

/** Ordinal string comparison, independent of locale. */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
