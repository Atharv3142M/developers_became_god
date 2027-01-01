import type { CatalogChange, CatalogHost, CatalogRevision, CatalogSecurity, CatalogSource } from '../../src/catalog/types.ts';
import type { DependencyStatus, VersionState } from '../../src/registry/query.ts';
import type { LicenseStatus } from '../../src/scanner/license.ts';
import type { SecurityState, Severity } from '../../src/security/types.ts';

export interface Word {
  label: string;
  why: string;
}
export type ScanKey = 'blocked' | 'needs-review' | 'complete' | 'builtin' | 'partial' | 'failed' | 'expired' | 'none';
export const NEEDS: Record<DependencyStatus, Word>;
export const LICENSE: Record<LicenseStatus | 'not-recorded', Word>;
export const SCAN: Record<ScanKey, Word>;
export type FindingsKey = 'found' | 'none' | 'incomplete' | 'unknown';
export const FINDINGS: Record<FindingsKey, Word>;
export const BLOCKER: Record<string, string>;
export function blockerText(code: string): string;
export const VERSION: Record<VersionState, Word>;
export const FRESHNESS: Record<CatalogSource['freshness'], Word>;
export const COVERAGE: Record<CatalogRevision['coverage'], Word>;
export const REVIEW: Record<'approved-standalone' | 'rejected' | 'none', Word>;
export const HOSTS: Record<CatalogHost['host'], string>;
export const HOST_EVIDENCE: Record<CatalogHost['evidence'], Word>;
export const PROVIDERS: Record<CatalogSecurity['provider'], string>;
export const PROVIDER_STATE: Record<SecurityState, Word>;
export const DECISION: Record<CatalogSecurity['decision'], Word>;
export const SEVERITIES: Severity[];
export const CHANGE: Record<CatalogChange['type'], string>;
export function count(n: number, one: string, many?: string): string;
export function needsLabel(status: DependencyStatus, requires: number): string;
export function licenseKey(license: { status: LicenseStatus; licenses: string[] } | null): string;
export function licenseLabel(key: string): string;
