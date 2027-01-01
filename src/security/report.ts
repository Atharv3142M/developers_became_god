// Puts one provider's result, the exceptions and the policy into one
// `dbg.security/v1` report. Any surprise ends in a report that does not pass.

import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { fixedReason, type Closure } from './closure.ts';
import { judge, type SecurityException } from './policy.ts';
import { emptyAnalysis, type Analysis, type SecurityProvider } from './provider.ts';
import { SECURITY_SCHEMA_VERSION, type SecurityReport } from './types.ts';

export interface ReportOptions {
  closure: Closure;
  provider: SecurityProvider;
  exceptions?: SecurityException[];
  signal?: AbortSignal;
  now?: Date;
}

export async function makeSecurityReport({
  closure,
  provider,
  exceptions = [],
  signal,
  now,
}: ReportOptions): Promise<SecurityReport> {
  const refused = provider.refuse(closure.refused.map((item) => fixedReason(item.code)));
  let analysis: Analysis = refused;
  if (closure.refused.length === 0) {
    const startedAt = new Date().toISOString();
    try {
      analysis = await provider.analyze(closure, signal);
    } catch {
      analysis = emptyAnalysis(
        refused.provider,
        'failed',
        [{ code: 'provider-error', message: 'The provider stopped on an unexpected error.' }],
        startedAt,
      );
    }
  }
  // Files that the scan could not read were never given to the provider.
  if (closure.omitted.length > 0 && (analysis.state === 'complete' || analysis.state === 'partial')) {
    analysis = {
      ...analysis,
      state: 'partial',
      reasons: [
        ...analysis.reasons,
        { code: 'unread-files', message: 'Some files could not be read from the source.' },
      ],
    };
  }
  const { expiresAt, ...judged } = judge(closure, analysis, exceptions, now ?? new Date());
  const content: Omit<SecurityReport, 'id' | 'time'> = {
    schemaVersion: SECURITY_SCHEMA_VERSION,
    provider: analysis.provider,
    subject: closure.subject,
    scope: {
      skills: closure.skills.map((skill) => skill.id),
      files: closure.files.length + closure.omitted.length,
      bytes: closure.files.reduce((sum, file) => sum + file.bytes.byteLength, 0),
      analyzed: analysis.analyzed,
      omitted: [...closure.omitted, ...analysis.omitted].sort((a, b) => compareStrings(a.path, b.path)),
    },
    ...judged,
    upstream: analysis.upstream,
  };
  const { schemaVersion, ...rest } = content;
  return {
    schemaVersion,
    id: `sha256:${sha256Hex(canonical(content))}`,
    ...rest,
    time: { startedAt: analysis.startedAt, finishedAt: analysis.finishedAt, expiresAt },
  };
}

/** JSON with sorted keys, so the id does not depend on how the object was built. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => compareStrings(a, b)))
      : item,
  );
}
