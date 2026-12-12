// Local read API and catalog page. GET only, bound to loopback by default.
// Upstream text is returned as JSON data and rendered with textContent in the
// page; no upstream Markdown is ever turned into HTML.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listingDigest, sha256Hex } from '../scanner/hash.ts';
import { CatalogQuery } from './query.ts';
import type { Registry } from './store.ts';
import type { ReviewRecord } from './types.ts';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WEB_DIR = fileURLToPath(new URL('./web/', import.meta.url));
const ASSETS: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
};

export interface ServeOptions {
  port?: number;
  host?: string;
  /** Root used to resolve try-it paths. Defaults to this repository. */
  repoRoot?: string;
}

export async function startServer(registry: Registry, options: ServeOptions = {}): Promise<{ server: Server; url: string }> {
  const query = new CatalogQuery(registry);
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const server = createServer((req, res) => {
    handle(query, repoRoot, req, res).catch(() => send(res, 500, { error: { code: 'internal', message: 'The registry could not answer.' } }));
  });
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 4173, host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  return { server, url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}/` };
}

async function handle(query: CatalogQuery, repoRoot: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET, HEAD');
    return send(res, 405, { error: { code: 'method-not-allowed', message: 'The registry API is read-only.' } });
  }
  const url = new URL(req.url ?? '/', 'http://localhost');
  const asset = ASSETS[url.pathname];
  if (asset) {
    const body = await readFile(join(WEB_DIR, asset.file));
    res.writeHead(200, { 'content-type': asset.type, ...securityHeaders(), 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] !== 'v1') return send(res, 404, notFound('route'));
  const params = url.searchParams;

  // GET /v1/search?q=&kind=skill|pack&source=&limit=
  if (parts.length === 2 && parts[1] === 'search') {
    const kind = params.get('kind');
    return send(res, 200, query.search(params.get('q') ?? '', {
      kind: kind === 'skill' || kind === 'pack' ? kind : undefined,
      source: params.get('source') ?? undefined,
      limit: Number(params.get('limit')) || undefined,
    }));
  }
  // GET /v1/skills/{id} and /v1/skills/{id}/versions (id is URL-encoded)
  if (parts[1] === 'skills' && (parts.length === 3 || (parts.length === 4 && parts[3] === 'versions'))) {
    const id = safeDecode(parts[2]);
    if (id === null) return send(res, 400, { error: { code: 'invalid-input', message: 'Malformed skill id.' } });
    if (parts.length === 4) {
      const versions = query.versions(id);
      return versions ? send(res, 200, { id, generation: query.generation, versions }) : send(res, 404, notFound('skill'));
    }
    const skill = query.skill(id);
    if (!skill) return send(res, 404, notFound('skill'));
    return send(res, 200, { ...skill, tryIt: await tryItFor(skill.reviewRecord, skill.digest, repoRoot) });
  }
  // GET /v1/packages/{id}
  if (parts.length === 3 && parts[1] === 'packages') {
    const id = safeDecode(parts[2]);
    const pack = id === null ? null : query.pack(id);
    return pack ? send(res, 200, pack) : send(res, 404, notFound('package'));
  }
  // GET /v1/sources
  if (parts.length === 2 && parts[1] === 'sources') return send(res, 200, { generation: query.generation, sources: query.sources() });
  // GET /v1/changes?cursor=<seq>&limit=
  if (parts.length === 2 && parts[1] === 'changes') {
    return send(res, 200, query.changes(Number(params.get('cursor')) || 0, Number(params.get('limit')) || 50));
  }
  return send(res, 404, notFound('route'));
}

/**
 * Try-it steps for a reviewed, repo-owned skill. The local files are hashed
 * the way the scanner hashes a module, so the page can say whether the copy
 * on disk is exactly the reviewed digest.
 */
export async function tryItFor(review: ReviewRecord | null, digest: string | null, repoRoot: string) {
  if (!review || review.decision !== 'approved-standalone' || !review.tryIt || review.digest !== digest) return null;
  const plan = review.tryIt;
  const skillDir = join(repoRoot, ...plan.skillPath.split('/'));
  let localDigest: string | null = null;
  try {
    localDigest = await localModuleDigest(skillDir);
  } catch {
    localDigest = null;
  }
  const pluginDir = join(repoRoot, ...plan.pluginDir.split('/'));
  return {
    host: plan.host,
    pluginDir,
    localDigest,
    matchesReviewedDigest: localDigest === review.digest,
    steps: [
      { title: 'Make a disposable project folder and enter it', command: 'mkdir dbg-demo-project; cd dbg-demo-project' },
      { title: 'Start Claude Code with this plugin loaded for this session only', command: `claude --plugin-dir "${pluginDir}"` },
      { title: 'Check discovery: type the plugin prefix and look for the skill in the command list', command: '/developers-became-god' },
      { title: 'Run the skill by name with a task', command: `${plan.invoke} ${plan.prompt}` },
    ],
    confirm: [
      'The command list shows developers-became-god:plan-project-skills.',
      'When it runs, Claude asks to read references/planning.md inside the plugin folder. That read comes from the skill, so it proves the skill loaded. Allow it.',
      'The answer is an Auto-mode plan with at most two skills, each marked as standalone, a set with dependencies, or a native plugin.',
      'A plain question without the command may be answered by another installed skill, so use the command to confirm.',
      'Nothing is written to your Claude settings. Quit the session and delete the folder to undo.',
    ],
  };
}

async function localModuleDigest(dir: string): Promise<string | null> {
  const files: Array<{ path: string; sha256: string }> = [];
  const walk = async (abs: string, rel: string) => {
    for (const item of await readdir(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(join(abs, item.name), childRel);
      else if (item.isFile()) files.push({ path: childRel, sha256: sha256Hex(new Uint8Array(await readFile(join(abs, item.name)))) });
    }
  };
  await walk(dir, '');
  return listingDigest(files);
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function notFound(what: string) {
  return { error: { code: 'not-found', message: `No ${what} at that location.` } };
}

function securityHeaders(): Record<string, string> {
  return {
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...securityHeaders(), 'cache-control': 'no-store' });
  res.end(`${JSON.stringify(body, null, 2)}\n`);
}
