// DBG's own static checks (src/evidence/findings.ts) as a security provider. It
// needs nothing installed and sends nothing anywhere.

import { inspectFile, RULES, RULES_VERSION, type Rule } from '../evidence/findings.ts';
import { sha256Hex } from '../scanner/hash.ts';
import { SCANNER_VERSION } from '../scanner/types.ts';
import { emptyAnalysis, NOT_CHECKED, type Analysis, type SecurityProvider } from './provider.ts';
import { clean, MAX_EXCERPT } from './text.ts';
import type { SecurityFinding, Severity } from './types.ts';

/** How much a match deserves attention. It says nothing about intent. */
export const NATIVE_SEVERITY: Record<Rule, Severity> = {
  'decodes-and-runs': 'critical',
  'hidden-characters': 'high',
  'overrides-instructions': 'high',
  'hides-from-user': 'high',
  'downloads-and-runs': 'high',
  'broad-delete': 'high',
  'bypasses-approval': 'high',
  'credential-location': 'medium',
  'encoded-block': 'medium',
  'hidden-comment': 'low',
  'network-command': 'low',
};

export const NATIVE_PROVIDER: Analysis['provider'] = {
  name: 'dbg-static',
  version: SCANNER_VERSION,
  rules: String(RULES_VERSION),
  config: `sha256:${sha256Hex(JSON.stringify(NATIVE_SEVERITY))}`,
  usedModel: false,
};

export const nativeProvider: SecurityProvider = {
  name: 'dbg-static',
  refuse: (reasons) => emptyAnalysis(NATIVE_PROVIDER, 'failed', reasons, new Date().toISOString()),
  async analyze(closure) {
    const startedAt = new Date().toISOString();
    const findings: SecurityFinding[] = [];
    const omitted: Analysis['omitted'] = [];
    for (const file of closure.files) {
      const found = inspectFile(file.path, file.bytes);
      if (found === null) omitted.push({ path: file.path, reason: 'not text' });
      for (const item of found ?? []) {
        findings.push({
          rule: item.rule,
          category: null,
          severity: NATIVE_SEVERITY[item.rule],
          path: item.path,
          line: item.line,
          message: `${RULES[item.rule]}${item.lines > 1 ? ` Also on ${item.lines - 1} more ${item.lines === 2 ? 'line' : 'lines'}.` : ''}`,
          excerpt: clean(item.excerpt, MAX_EXCERPT),
        });
      }
    }
    return {
      provider: NATIVE_PROVIDER,
      state: omitted.length > 0 ? 'partial' : 'complete',
      reasons: omitted.length > 0 ? [{ code: 'files-not-analyzed', message: 'Some files are not text, so they were not checked.' }] : [],
      findings,
      suppressed: [],
      analyzed: closure.files.length - omitted.length,
      omitted,
      advisories: NOT_CHECKED,
      upstream: { recommendation: null, score: null },
      cautions: [],
      startedAt,
      finishedAt: new Date().toISOString(),
    };
  },
};
