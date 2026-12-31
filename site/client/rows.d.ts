import type { DependencyStatus } from '../../src/registry/query.ts';
import type { Markup } from './html.js';
import type { FacetResult, Row, SearchState } from './search.js';

export function blocks(figure: { needs: DependencyStatus; requires: number; unresolved: number; stopped: boolean }): Markup;
export function skillRow(row: Row, base: string, options?: { stars?: boolean }): Markup;
export function facetList(facets: FacetResult[]): Markup;
export function sortOptions(state: SearchState): Markup;
export function pager(result: { page: number; pages: number }, state: SearchState): Markup;
