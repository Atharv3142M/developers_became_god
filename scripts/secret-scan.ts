// Credential scan for changed files. It reports the file and the kind of secret,
// never the matched text, and it says which files it could not read.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Patterns for credentials that must never be committed.
export const SECRET_PATTERNS: [string, RegExp][] = [
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Stripe live key', /\b[sr]k_live_[0-9a-zA-Z]{16,}/],
];

export type ScanReport = {
  scanned: number;
  // Files that exist but were not read as text, such as binary files. A scan that
  // did not read a file has no evidence about it, so the caller must fail.
  notScanned: string[];
  findings: string[];
};

// A file that no longer exists was deleted, so there is nothing to scan.
export function scanFiles(root: string, files: string[]): ScanReport {
  const report: ScanReport = { scanned: 0, notScanned: [], findings: [] };
  for (const file of files) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const bytes = readFileSync(path);
    if (bytes.includes(0)) {
      report.notScanned.push(`${file} (binary)`);
      continue;
    }
    const text = bytes.toString('utf8');
    report.scanned++;
    for (const [label, pattern] of SECRET_PATTERNS) {
      if (pattern.test(text)) report.findings.push(`${file}: looks like a ${label}`);
    }
  }
  return report;
}
