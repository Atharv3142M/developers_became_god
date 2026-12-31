import type { CatalogHost } from '../../src/catalog/types.ts';
import type { DependencyStatus } from '../../src/registry/query.ts';
import type { ScanKey } from './words.js';

/** One skill in the index. The order is documented by `decode`. */
export type IndexRow = [
  slug: string, name: string, description: string | null, source: number, topics: number[], pack: number, needs: number, requires: number, unresolved: number,
  license: string, hosts: string[], states: number[], scan: ScanKey, changed: number, evidence: number, commit: string, copy?: number, argument?: string, ref?: string,
];
export interface IndexMeta {
  version: number;
  skills: number;
  sources: Array<[slug: string, alias: string, stars: number | null, checkedAt: string | null]>;
  topics: string[];
  packs: string[];
  /** File names of the rows, next to this file. */
  chunks: string[];
}
export interface Row {
  slug: string;
  name: string;
  description: string | null;
  /** The same name appears more than once in its source, so the folder is shown. */
  ambiguous: boolean;
  copy: number;
  /** The inspect command, or null when a name is unsafe for a shell. */
  inspect: string | null;
  source: { slug: string; alias: string; stars: number | null; checkedAt: string | null };
  topics: string[];
  pack: string | null;
  needs: DependencyStatus;
  requires: number;
  unresolved: number;
  license: string;
  hosts: string[];
  states: string[];
  scan: ScanKey;
  changed: number;
  evidence: number;
  commit: string;
}
export interface SearchState {
  q: string;
  filters: Record<string, string[]>;
  sort: string;
  page: number;
}
export interface FacetResult {
  key: string;
  label: string;
  values: Array<{ value: string; text: string; count: number; chosen: boolean }>;
}
export interface SearchResult {
  total: number;
  page: number;
  pages: number;
  items: Row[];
  facets: FacetResult[];
}
export const INDEX_VERSION: number;
export const PAGE_SIZE: number;
export function publisherOf(alias: string): string;
export const FACETS: Array<{ key: string; label: string; values(row: Row): string[]; text(value: string): string; order?: string[] }>;
export const SORTS: Record<string, string>;
export const STATES: string[];
/** The three exclusive overall states: every skill has exactly one. */
export const OVERALL_STATES: string[];
export function decode(meta: IndexMeta, rows: IndexRow[], now?: number): Row[];
export function terms(query: string): string[];
export function typos(term: string): number;
export function near(a: string, b: string, max: number): boolean;
export function exactWords(query: string): string[];
export function score(row: Row, wanted: string[], exact?: string[]): number;
export function suggest(rows: Row[], query: string, limits?: { skills?: number; topics?: number }): { skills: Row[]; topics: string[] };
export function parseState(params: URLSearchParams): SearchState;
export function toParams(state: SearchState): URLSearchParams;
export function search(rows: Row[], state: SearchState, size?: number): SearchResult;
export function hostValues(hosts: CatalogHost[]): string[];
