// Read API and catalog page. GET only, without sign-in. It listens on a loopback
// address. Behind a TLS proxy it needs a public name, and then has limits too.
// Upstream text is returned as JSON data and rendered with textContent in the
// page; no upstream Markdown is ever turned into HTML.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkListen, Gate, timeouts, type GateOptions } from '../mcp/gate.ts';
import { ScanError } from '../scanner/errors.ts';
import { listingDigest, sha256Hex } from '../scanner/hash.ts';
import { KNOWN_IDS, LICENSE_STATUSES } from '../scanner/license.ts';
import { CatalogQuery, DEPENDENCY_STATUSES } from './query.ts';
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

const MAX_URL_LENGTH = 4096;
const MAX_ANSWER = 16 * 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export interface ServeOptions extends GateOptions {
  port?: number;
  /** The address to listen on. More than loopback needs `publicHost`. */
  host?: string;
  /** Root used to resolve try-it paths. Defaults to this repository. */
  repoRoot?: string;
}

/** Takes a registry, or a function that gives the current catalog for each request. */
export async function startServer(registry: Registry | (() => Promise<CatalogQuery>), options: ServeOptions = {}): Promise<{ server: Server; url: string; close: (graceMs?: number) => Promise<void> }> {
  const host = options.host ?? '127.0.0.1';
  if (options.publicHost === undefined && !LOOPBACK.has(host)) throw new ScanError('invalid-input', 'The local registry serves loopback addresses only: 127.0.0.1, ::1 or localhost.');
  checkListen(host, options.publicHost);
  const isPublic = options.publicHost !== undefined;
  const gate = new Gate({ ...(isPublic ? { requestsPerMinute: 1_200, maxConcurrent: 100 } : {}), ...options });
  const fixed = typeof registry === 'function' ? null : new CatalogQuery(registry);
  const current = typeof registry === 'function' ? registry : async () => fixed as CatalogQuery;
  // The steps name folders on this machine, which only its own user may see.
  const repoRoot = isPublic ? null : options.repoRoot ?? REPO_ROOT;
  const server = createServer(timeouts(options), (req, res) => {
    const answer = async (): Promise<void> => {
      if (gate.closing) res.setHeader('connection', 'close');
      if (await gate.health(req, res, current)) return;
      gate.watch(req, res, { route: ASSETS[(req.url ?? '').split('?')[0]] ? 'page' : req.url?.startsWith('/v1/') ? 'api' : 'other' });
      const refused = gate.knownHost(req) ? gate.refuse(req) : null;
      if (refused) {
        res.setHeader('retry-after', refused.retryAfter);
        return send(req, res, refused.status, { error: { code: refused.status === 429 ? 'rate-limited' : 'busy', message: refused.message } });
      }
      await handle(current, gate, repoRoot, req, res);
    };
    answer().catch((error: unknown) => {
      if (error instanceof ScanError && error.code === 'invalid-input') return send(req, res, 400, { error: { code: error.code, message: error.message } });
      if (error instanceof ScanError && error.code === 'conflict') return send(req, res, 409, { error: { code: error.code, message: error.message } });
      send(req, res, 500, { error: { code: 'internal', message: 'The registry could not answer.' } });
    });
  });
  if (isPublic) {
    server.maxConnections = 200;
    server.timeout = 30_000;
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 4173, host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  return { server, url: `http://${host.includes(':') ? `[${host}]` : host}:${port}/`, close: (graceMs) => gate.close(server, graceMs) };
}

async function handle(current: () => Promise<CatalogQuery>, gate: Gate, repoRoot: string | null, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET, HEAD');
    return send(req, res, 405, { error: { code: 'method-not-allowed', message: 'The registry API is read-only.' } });
  }
  // A website that rebinds its own name to 127.0.0.1 still sends that name here.
  if (!gate.knownHost(req)) {
    return send(req, res, 403, { error: { code: 'forbidden-host', message: gate.publicHost ? 'Unknown host.' : 'The registry answers only to a loopback host name.' } });
  }
  const target = req.url ?? '/';
  if (!target.startsWith('/') || target.length > MAX_URL_LENGTH) throw new ScanError('invalid-input', 'Malformed or oversized request URL.');
  const url = new URL(`http://localhost${target}`);
  const asset = ASSETS[url.pathname];
  if (asset) {
    const body = await readFile(join(WEB_DIR, asset.file));
    res.writeHead(200, { 'content-type': asset.type, ...securityHeaders(), 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] !== 'v1') return send(req, res, 404, notFound('route'));
  const params = url.searchParams;
  const query = await current();

  // GET /v1/search?q=&kind=&source=&host=&dependency=&license=&licenseStatus=&limit=&cursor=
  if (parts.length === 2 && parts[1] === 'search') {
    const q = params.get('q') ?? '';
    if (q.length > 200) throw new ScanError('invalid-input', 'q is limited to 200 characters.');
    return send(req, res, 200, query.search(q, {
      kind: choice(params, 'kind', ['skill', 'pack']),
      dependency: choice(params, 'dependency', DEPENDENCY_STATUSES),
      license: choice(params, 'license', KNOWN_IDS),
      licenseStatus: choice(params, 'licenseStatus', [...LICENSE_STATUSES, 'not-recorded']),
      source: params.get('source') || undefined,
      host: params.get('host') || undefined,
      limit: integer(params, 'limit', 1, 200),
      cursor: params.get('cursor') || undefined,
    }));
  }
  // GET /v1/skills/{id}, /v1/skills/{id}/versions and /v1/skills/{id}/diff?from=&to= (id is URL-encoded)
  if (parts[1] === 'skills' && (parts.length === 3 || (parts.length === 4 && ['versions', 'diff'].includes(parts[3])))) {
    const id = decodeId(parts[2]);
    if (parts[3] === 'diff') {
      const diff = query.diff(id, digest(params, 'from'), digest(params, 'to'));
      return diff ? send(req, res, 200, diff) : send(req, res, 404, notFound('skill version'));
    }
    if (parts.length === 4) {
      const versions = query.versions(id);
      return versions ? send(req, res, 200, { id, generation: query.generation, versions }) : send(req, res, 404, notFound('skill'));
    }
    const skill = query.skill(id);
    if (!skill) return send(req, res, 404, notFound('skill'));
    return send(req, res, 200, { ...skill, tryIt: repoRoot === null ? null : await tryItFor(skill.reviewRecord, skill.digest, repoRoot) });
  }
  // GET /v1/packages/{id}
  if (parts.length === 3 && parts[1] === 'packages') {
    const pack = query.pack(decodeId(parts[2]));
    return pack ? send(req, res, 200, pack) : send(req, res, 404, notFound('package'));
  }
  // GET /v1/sources
  if (parts.length === 2 && parts[1] === 'sources') return send(req, res, 200, { generation: query.generation, sources: query.sources() });
  // GET /v1/changes?cursor=<seq>&limit=
  if (parts.length === 2 && parts[1] === 'changes') {
    return send(req, res, 200, query.changes(integer(params, 'cursor', 0, Number.MAX_SAFE_INTEGER) ?? 0, integer(params, 'limit', 1, 500) ?? 50));
  }
  return send(req, res, 404, notFound('route'));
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
  // The npm package has no plugin folder, so there is nothing local to try.
  if (!localDigest) return null;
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

function decodeId(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ScanError('invalid-input', 'Malformed id. URL-encode it once.');
  }
}

function integer(params: URLSearchParams, name: string, min: number, max: number): number | undefined {
  const text = params.get(name);
  if (text === null || text === '') return undefined;
  const value = Number(text);
  if (!/^\d{1,16}$/.test(text) || value < min || value > max) throw new ScanError('invalid-input', `${name} must be a whole number from ${min} to ${max}.`);
  return value;
}

function choice<T extends string>(params: URLSearchParams, name: string, allowed: readonly T[]): T | undefined {
  const text = params.get(name);
  if (text === null || text === '') return undefined;
  if (!(allowed as readonly string[]).includes(text)) throw new ScanError('invalid-input', `${name} must be one of: ${allowed.join(', ')}.`);
  return text as T;
}

function digest(params: URLSearchParams, name: string): string {
  const text = params.get(name) ?? '';
  if (!/^sha256:[0-9a-f]{64}$/.test(text)) throw new ScanError('invalid-input', `${name} must be a skill digest (sha256:…).`);
  return text;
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

function send(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  let text = `${JSON.stringify(body, null, 2)}\n`;
  if (text.length > MAX_ANSWER) {
    status = 500;
    text = `${JSON.stringify({ error: { code: 'too-large', message: 'The answer is too large. Ask for less.' } }, null, 2)}\n`;
  }
  const headers: Record<string, string> = { ...securityHeaders(), 'cache-control': status === 200 ? 'no-cache' : 'no-store' };
  if (status === 200) {
    headers.etag = `"${sha256Hex(text).slice(0, 32)}"`;
    if (req.headers['if-none-match'] === headers.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
  }
  res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' });
  res.end(text);
}
