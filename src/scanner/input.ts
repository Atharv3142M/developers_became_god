import { ScanError } from './errors.ts';
import type { RepoCoordinates } from './types.ts';

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Accepts `owner/name` or an `https://github.com/owner/name` URL. Other hosts
 * and URL forms are rejected so the scanner never fetches arbitrary URLs.
 */
export function parseRepository(input: string): RepoCoordinates {
  let value = input.trim();
  const url = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(value);
  if (url) value = `${url[1]}/${url[2]}`;
  else if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    throw new ScanError('invalid-input', 'Only github.com repository URLs or owner/name are accepted.');
  }
  const parts = value.split('/');
  if (parts.length !== 2) throw new ScanError('invalid-input', 'Repository must look like owner/name.');
  const [owner, name] = parts;
  if (!OWNER.test(owner) || !NAME.test(name) || name === '.' || name === '..') {
    throw new ScanError('invalid-input', 'Repository owner or name contains unsupported characters.');
  }
  return { owner, name };
}

export function validateRef(ref: string): string {
  const value = ref.trim();
  if (value === '') throw new ScanError('invalid-input', 'An explicit ref is required.');
  if (value.length > 255 || /[\s\u0000-\u001f\u007f~^:?*[\\]/.test(value) || value.includes('..')) {
    throw new ScanError('invalid-input', 'Ref contains characters that Git does not allow.');
  }
  return value;
}
