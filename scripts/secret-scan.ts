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
  // Binary files scanned as raw bytes, decoded as latin1. Compressed content inside
  // them cannot be seen, so this does not prove they are clean.
  binaryScanned: number;
  // Files that could not be read at all. A scan that did not read a file has no
  // evidence about it, so the caller must fail.
  notScanned: string[];
  findings: string[];
};

// A file that no longer exists was deleted, so there is nothing to scan.
export function scanFiles(root: string, files: string[]): ScanReport {
  const report: ScanReport = { scanned: 0, binaryScanned: 0, notScanned: [], findings: [] };
  for (const file of files) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      report.notScanned.push(`${file} (unreadable)`);
      continue;
    }
    const binary = bytes.includes(0);
    // Text is decoded as UTF-8. Binary files are matched as latin1 so every byte
    // stays visible to the patterns, which are ASCII.
    const text = binary ? bytes.toString('latin1') : bytes.toString('utf8');
    if (binary) report.binaryScanned++;
    else report.scanned++;
    for (const [label, pattern] of SECRET_PATTERNS) {
      if (pattern.test(text)) report.findings.push(`${file}: looks like a ${label}`);
    }
  }
  return report;
}
