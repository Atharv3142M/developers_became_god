// Text that a security report repeats from a scanner or a skill. All of it is
// untrusted: it is bounded, shows its invisible characters and loses anything
// that looks like a secret. The redaction is a guess, not a guarantee.

import { visible } from '../evidence/findings.ts';

const REMOVED = '[removed]';

const SECRETS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*/g, REMOVED],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|npm_|sk-|sk_live_|rk_live_|xox[abeprs]-|AIza|hf_|pypi-)[\w-]{6,}/g, REMOVED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{8,}/g, REMOVED],
  [/\beyJ[\w-]{8,}(?:\.[\w-]*){0,2}/g, REMOVED],
  [/(:\/\/[^\s/:@]{1,100}:)[^\s/@]{1,200}@/g, `$1${REMOVED}@`],
  [/\b(bearer\s{1,4})[\w.~+/=-]{8,}/gi, `$1${REMOVED}`],
  [/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|credential)[\w-]{0,20}["']?\s{0,4}[:=]\s{0,4}["']?)[^\s"',;)\]}]{6,}/gi, `$1${REMOVED}`],
  // A long run with letters and digits, such as an unknown key or a hash.
  [/(?<![\w+=-])(?=[\w+=-]{0,200}\d)(?=[\w+=-]{0,200}[A-Za-z])[\w+=-]{32,}/g, REMOVED],
];

export function clean(text: string, limit: number): string {
  let result = text.slice(0, 4_000);
  for (const [pattern, replacement] of SECRETS) result = result.replace(pattern, replacement);
  result = visible(result).trim();
  return result.length > limit ? `${result.slice(0, limit - 1)}…` : result;
}

export const MAX_MESSAGE = 300;
export const MAX_EXCERPT = 160;
