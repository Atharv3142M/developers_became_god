// Turns a catalog snapshot into the files of the website. Everything is made in
// memory first, so a failure leaves nothing half written. The same input gives
// the same bytes.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildModel, readCatalog, readDistinct, readSecurityFile, scanKey } from './model.ts';
import { docsIndex } from './docs-index.ts';
import { changes, explore, home, topicPages, topics } from './pages/catalog.ts';
import { compare, security, securityLists } from './pages/security.ts';
import { skillPages } from './pages/skill.ts';
import { packPages, packs, sourcePages, sources } from './pages/sources.ts';
import { textPages } from './pages/text.ts';
import { renderPage, type Page, type Site } from './ui.ts';

const HERE = fileURLToPath(new URL('./', import.meta.url));
/** Rows in one file of the search index. */
export const CHUNK = 2000;

export interface BuildOptions {
  /** The text of catalog/duplicates.json beside the snapshot, when there is one. */
  duplicates?: string | null;
  /** The snapshot's text. */
  catalog: string;
  notices: string;
  /** Path that the site is served under, such as `/developers_became_god/`. */
  base?: string;
  /** Such as `https://example.org`. Without it there are no canonical addresses and no sitemap. */
  origin?: string | null;
  /** Lets search engines list the site. */
  indexable?: boolean;
  /** The text of catalog/security.json, when it is supplied. */
  security?: string | null;
  /** Builds the privacy and terms pages. Off by default, until the owner approves their text. */
  legalPages?: boolean;
}

export type Files = Map<string, Uint8Array>;

export async function buildSite(options: BuildOptions): Promise<{ files: Files; pages: Page[] }> {
  const base = options.base ?? '/';
  const origin = options.origin ?? null;
  if (!/^\/(?:[A-Za-z0-9._~-]+\/)*$/.test(base) || base.split('/').some((part) => /^\.+$/.test(part)))
    throw new Error('The base has to start and end with a slash, such as /skills/.');
  if (origin !== null && (!URL.canParse(origin) || new URL(origin).origin !== origin || !/^https?:/.test(origin)))
    throw new Error('The origin has to be a scheme and a host, such as https://example.org.');
  if (options.indexable && origin === null) throw new Error('A site for search engines needs its origin.');
  const catalog = readCatalog(options.catalog);
  if (options.indexable && catalog.data === 'synthetic')
    throw new Error('A site with made-up data must stay out of search engines.');

  const files: Files = new Map();
  const put = (path: string, content: string | Uint8Array) => {
    if (files.has(path)) throw new Error(`Two files want the path ${path}.`);
    files.set(path, typeof content === 'string' ? new TextEncoder().encode(content) : content);
  };

  const parts: Array<[string, Uint8Array]> = [];
  for (const folder of ['client', 'assets']) {
    for (const entry of (await readdir(join(HERE, folder), { recursive: true, withFileTypes: true })).filter((item) =>
      item.isFile(),
    )) {
      const path = join(entry.parentPath, entry.name);
      const name = path.slice(join(HERE, folder).length + 1).replaceAll('\\', '/');
      if (name.endsWith('.d.ts')) continue;
      const bytes = await readFile(path);
      // A checkout on Windows may have other line ends.
      parts.push([
        name,
        /\.(js|css|svg|txt)$/.test(name)
          ? new TextEncoder().encode(bytes.toString('utf8').replaceAll('\r\n', '\n'))
          : new Uint8Array(bytes),
      ]);
    }
  }
  parts.sort(([a], [b]) => (a < b ? -1 : 1));
  const assets = `assets-${fingerprint(parts.flat())}`;
  for (const [name, bytes] of parts) put(`${assets}/${name}`, bytes);

  const distinct = readDistinct(options.duplicates ?? null, catalog);
  const model = buildModel(catalog, distinct?.copies);
  const data: Array<[string, string]> = [];
  const chunks: string[] = [];
  for (let at = 0; at < model.index.length; at += CHUNK) {
    chunks.push(`rows-${chunks.length}.json`);
    data.push([chunks.at(-1) as string, JSON.stringify(model.index.slice(at, at + CHUNK))]);
  }
  data.push(['index.json', JSON.stringify({ ...model.meta, chunks })]);
  for (const skill of catalog.skills)
    data.push([
      `skills/${skill.slug}.json`,
      JSON.stringify({ ...skill, sourceAlias: model.sources.get(skill.source)?.alias, scan: scanKey(skill, catalog) }),
    ]);
  // The search index for the docs. It is part of the data, so it changes the folder name when a page changes.
  const evidence = options.security ? readSecurityFile(options.security, catalog.skills) : null;
  const probe: Site = {
    model,
    distinct,
    base,
    origin,
    indexable: options.indexable ?? false,
    legal: options.legalPages ?? false,
    evidence,
    snapshot: '',
    assets,
    data: '',
  };
  data.push(['docs.json', JSON.stringify(docsIndex(textPages(probe, options.notices.replaceAll('\r\n', '\n'))))]);
  const folder = `data-${fingerprint(data.flat())}`;
  for (const [name, text] of data) put(`${folder}/${name}`, text);

  const site: Site = {
    model,
    distinct,
    base,
    origin,
    indexable: options.indexable ?? false,
    legal: options.legalPages ?? false,
    evidence,
    snapshot: createHash('sha256').update(options.catalog).digest('hex'),
    assets,
    data: folder,
  };
  const pages = [
    home(site),
    explore(site),
    ...skillPages(site),
    packs(site),
    ...packPages(site),
    sources(site),
    ...sourcePages(site),
    topics(site),
    ...topicPages(site),
    changes(site),
    compare(site),
    security(site),
    ...securityLists(site),
    ...textPages(site, options.notices.replaceAll('\r\n', '\n')),
  ];
  for (const page of pages)
    put(page.path === '' || page.path.endsWith('/') ? `${page.path}index.html` : page.path, renderPage(site, page));

  put('catalog.json', options.catalog);
  // Pages that must stay out of search engines say so themselves. Blocking them here would hide that.
  put('robots.txt', `User-agent: *\nAllow: /\n${site.indexable ? `Sitemap: ${origin}${base}sitemap.xml\n` : ''}`);
  if (site.indexable)
    put(
      'sitemap.xml',
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages
        .filter((page) => !page.hidden)
        .map(
          (page) => `<url><loc>${origin}${base}${page.path.split('/').map(encodeURIComponent).join('/')}</loc></url>`,
        )
        .join('\n')}\n</urlset>\n`,
    );
  return { files, pages };
}

function fingerprint(parts: Array<string | Uint8Array>): string {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(`${part.length}:`).update(part);
  return hash.digest('hex').slice(0, 12);
}

/** Download sizes that matter for a first visit, compressed. */
export function weigh(files: Files): { scripts: number; css: number; fonts: number; index: number } {
  const sum = (test: RegExp) =>
    [...files].filter(([path]) => test.test(path)).reduce((total, [, bytes]) => total + gzipSync(bytes).length, 0);
  return {
    scripts: sum(/^assets-[^/]+\/(?!compare).*\.js$/),
    css: sum(/\.css$/),
    fonts: sum(/\.woff2$/),
    index: sum(/^data-[^/]+\/(index|rows-\d+)\.json$/),
  };
}
