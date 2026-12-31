import { visible } from '../evidence/findings.ts';

/** Upstream text for the snapshot: invisible characters written out, on one line, and never longer than `max`. */
export function clip(text: string, max: number): string {
  // Only the start can matter, and each character can grow when it is written out.
  const shown = visible(text.slice(0, max + 1).replace(/\p{Surrogate}/gu, '\ufffd')).trim();
  if (shown.length <= max) return shown;
  // Cuts no pair of surrogates and no written-out character in half.
  return `${shown.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '').replace(/\\u?\{?[0-9a-f]{0,6}$/, '')}…`;
}
