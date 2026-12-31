import type { DependencyStatus } from '../../src/registry/query.ts';
import type { Markup } from './html.js';
import type { Row } from './search.js';

export function blocks(figure: { needs: DependencyStatus; requires: number; unresolved: number; stopped: boolean }): Markup;
export function skillRow(row: Row, base: string, options?: { stars?: boolean }): Markup;
