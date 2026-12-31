// The text of the documentation pages, for search. The build writes it as
// docs.json beside the catalog, so a change to a page changes the data folder's name.

import { type Page } from './ui.ts';

export interface DocEntry {
  path: string;
  title: string;
  description: string;
  /** The page's words, without markup. */
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

/** Removes tags and decodes the few entities that the page template writes. */
export function textOf(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#39|amp|lt|gt|quot|apos|nbsp);/g, (match, name: string) => ENTITIES[name] ?? match)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Only the pages in the Docs section, in the order the pages are given. */
export function docsIndex(pages: Page[]): DocEntry[] {
  return pages
    .filter((page) => page.section === 'docs' && !page.hidden)
    .map((page) => ({ path: page.path, title: page.title, description: page.description, text: textOf(String(page.body)) }));
}
