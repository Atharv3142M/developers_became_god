// Builds the public website from a catalog snapshot. Offline.
//
//   node scripts/build-site.ts --catalog <file> [--out <folder>] [--base <path>] [--origin <address>] [--indexable] [--serve [--port <n>]]
//
// Without --catalog it uses site/catalog.json, a snapshot of real public skills.
// Give it test/fixtures/site/catalog.json to see every state, with made-up data.
// --serve shows the result on this computer only. docs/website.md has the details.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildSite, weigh, type Files } from '../site/build.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
/** Marks a folder as made by this script. Only such a folder is replaced. */
export const MARKER = '.dbg-site';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8', xml: 'application/xml; charset=utf-8',
};

/** Writes next to the target and swaps, so a failed build leaves the last one in place. */
export async function writeSite(files: Files, out: string): Promise<void> {
  const exists = await stat(out).then(() => true, () => false);
  if (exists) {
    const names = await readdir(out);
    if (names.length > 0 && !names.includes(MARKER)) throw new Error(`${out} holds something that this script did not make. Choose another folder.`);
  }
  const next = `${out}.next-${process.pid}`;
  const old = `${out}.old-${process.pid}`;
  try {
    for (const [path, bytes] of files) {
      const target = join(next, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    await writeFile(join(next, MARKER), 'Made by scripts/build-site.ts. The next build replaces this folder.\n');
    if (exists) await rename(out, old);
    try {
      await rename(next, out);
    } catch (error) {
      if (exists) await rename(old, out);
      throw error;
    }
  } finally {
    await rm(next, { recursive: true, force: true });
  }
  await rm(old, { recursive: true, force: true });
}

/** Answers from memory, so no request can reach another file. */
export function serveSite(files: Files, base: string): Server {
  return createServer((request, response) => {
    const send = (code: number, path: string, headers: Record<string, string> = {}) => {
      const body = files.get(path);
      response.writeHead(code, { 'content-type': TYPES[path.split('.').at(-1) as string] ?? 'application/octet-stream', 'cache-control': /^(assets|data)-/.test(path) ? 'max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff', ...headers });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') return void response.writeHead(405, { allow: 'GET, HEAD' }).end();
    let path: string;
    try {
      path = decodeURIComponent((request.url ?? '/').split('?')[0]);
    } catch {
      return void response.writeHead(400).end();
    }
    if (path === '/' && base !== '/') return void response.writeHead(302, { location: base }).end();
    const inside = path.startsWith(base) ? path.slice(base.length) : null;
    if (inside === null) return send(404, '404.html');
    if (files.has(inside)) return send(200, inside);
    if ((inside === '' || inside.endsWith('/')) && files.has(`${inside}index.html`)) return send(200, `${inside}index.html`);
    if (files.has(`${inside}/index.html`)) return void response.writeHead(301, { location: `${base}${inside.split('/').map(encodeURIComponent).join('/')}/` }).end();
    return send(404, '404.html');
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { catalog: { type: 'string' }, out: { type: 'string' }, base: { type: 'string', default: '/' }, origin: { type: 'string' }, indexable: { type: 'boolean' }, 'legal-pages': { type: 'boolean' }, security: { type: 'string' }, serve: { type: 'boolean' }, port: { type: 'string', default: '4180' } },
  });
  const catalog = resolve(values.catalog ?? join(ROOT, 'site', 'catalog.json'));
  const out = resolve(values.out ?? join(ROOT, 'dist', 'site'));
  const duplicates = await readFile(join(dirname(catalog), 'duplicates.json'), 'utf8').catch(() => null);
  const { files, pages } = await buildSite({ catalog: await readFile(catalog, 'utf8'), duplicates, notices: await readFile(join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8'), base: values.base, origin: values.origin, indexable: values.indexable, legalPages: values['legal-pages'], security: values.security ? await readFile(resolve(values.security), 'utf8') : null });
  await writeSite(files, out);
  const weight = weigh(files);
  const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
  process.stdout.write(`${out}\n${pages.length} pages, ${files.size} files. Compressed: scripts ${kb(weight.scripts)}, styles ${kb(weight.css)}, fonts ${kb(weight.fonts)}, search index ${kb(weight.index)}.\n`);
  if (!values.serve) return;
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port has to be a number from 0 to 65535.');
  const server = serveSite(files, values.base);
  server.on('error', (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    process.stdout.write(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : port}${values.base}\n`);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
