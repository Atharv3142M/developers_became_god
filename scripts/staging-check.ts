// Tries the hosted setup without putting anything online.
//
//   node scripts/staging-check.ts
//     Starts the servers as a child process behind a small TLS proxy on this
//     machine, then checks them, a refresh, restarts, and a backup.
//   node scripts/staging-check.ts --url https://mcp.example.com [--ca <pem>] [--connect <ip:port>] [--limits]
//     Checks servers that already run, such as the containers in deploy/.
//     --limits sends requests until one is refused.

import { spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { request as plainRequest } from 'node:http';
import { createServer, request, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MODERN_VERSION } from '../src/mcp/server.ts';
import { TOOLS } from '../src/mcp/tools.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { Registry } from '../src/registry/store.ts';
import { scanRepository } from '../src/scanner/scan.ts';

const SERVE = fileURLToPath(new URL('../src/mcp/serve.ts', import.meta.url));
const HOST = 'mcp.example.com';

export interface Target {
  /** The public name, which is also the name in the certificate. */
  host: string;
  /** Where to connect. */
  address: string;
  port: number;
  ca?: string;
}

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

interface Answer { status: number; headers: Record<string, unknown>; text: string; json: any }

function send(target: Target, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: target.address, port: target.port, servername: target.host, ca: target.ca, path, method: options.method ?? 'GET', headers: { host: target.host, ...options.headers }, agent: false, timeout: 20_000 }, (res) => {
      let text = '';
      res.on('data', (part) => { text += part; });
      res.on('error', reject);
      res.on('end', () => {
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch { /* Not every answer is JSON. */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('No answer in 20 seconds.')));
    req.on('error', reject);
    req.end(options.body);
  });
}

const META = { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} };

function rpc(target: Target, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, id: string | number = 1): Promise<Answer> {
  return send(target, '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': method, ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: META } }),
  });
}

async function call(target: Target, name: string, args: object, id?: number): Promise<any> {
  const { status, json, text } = await rpc(target, 'tools/call', { name, arguments: args }, {}, id);
  if (status !== 200 || json?.result?.isError !== false) throw new Error(`${name} answered ${status}: ${text.slice(0, 200)}`);
  return json.result.structuredContent;
}

/** Runs one check. An error is a failed check, not the end. */
async function check(checks: Check[], name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
    checks.push({ name, ok: true });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
}

function same(actual: unknown, expected: unknown, what: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${what}: ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`);
}

/** What anyone on the internet would see. It stays under the default limit of a client. */
export async function checkTarget(target: Target): Promise<Check[]> {
  const checks: Check[] = [];
  await check(checks, 'the certificate and the tool list', async () => {
    const { status, json } = await rpc(target, 'tools/list');
    same([status, json?.result?.tools?.map((tool: { name: string }) => tool.name)], [200, TOOLS.map((tool) => tool.name)], 'tools');
  });
  await check(checks, 'all six tools answer', async () => {
    const id = (await call(target, 'search_skills', { query: 'skills', limit: 1 })).results[0]?.id;
    if (!id) throw new Error('The catalog has no skill that matches "skills".');
    const { digest } = await call(target, 'get_skill_version', { id });
    await call(target, 'compare_versions', { id, from: digest, to: digest });
    for (const name of ['explain_install_plan', 'get_compatibility', 'get_revocation_status']) await call(target, name, { id });
  });
  await check(checks, 'an older client works without a session', async () => {
    const old = (body: object) => send(target, '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', ...body }) });
    const hello = await old({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'staging', version: '1' } } });
    same([hello.status, hello.json?.result?.protocolVersion, hello.headers['mcp-session-id']], [200, '2025-11-25', undefined], 'initialize');
    same((await old({ method: 'notifications/initialized' })).status, 202, 'notification');
    same((await old({ id: 2, method: 'tools/list' })).json?.result?.tools?.length, TOOLS.length, 'tools');
  });
  await check(checks, 'ten callers at once each get their own answer', async () => {
    const ids = Array.from({ length: 10 }, (_, index) => index);
    same((await Promise.all(ids.map((id) => rpc(target, 'tools/list', {}, {}, id)))).map(({ json }) => json?.id), ids, 'ids');
  });
  await check(checks, 'bad requests are refused', async () => {
    const statuses: Array<[string, Promise<Answer>, number]> = [
      ['a page on another site', rpc(target, 'tools/list', {}, { origin: 'https://evil.example' }), 403],
      ['a header that differs from the body', rpc(target, 'tools/list', {}, { 'mcp-method': 'tools/call' }), 400],
      ['an unknown method', rpc(target, 'resources/list'), 404],
      ['an unknown tool', rpc(target, 'tools/call', { name: 'install_skill', arguments: {} }), 200],
      ['GET', send(target, '/mcp'), 405],
      ['plain text', send(target, '/mcp', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }), 415],
      ['a large body', send(target, '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(70_000) }), 413],
    ];
    for (const [what, answer, status] of statuses) same((await answer).status, status, what);
    same((await rpc(target, 'tools/call', { name: 'install_skill', arguments: {} })).json?.error?.code, -32602, 'an unknown tool');
    const url = await rpc(target, 'tools/call', { name: 'get_skill_version', arguments: { id: 'https://example.com/skill' } });
    same(url.json?.result?.isError, true, 'an address instead of an id');
  });
  await check(checks, 'the health checks are not public', async () => {
    for (const path of ['/healthz', '/readyz']) same((await send(target, path)).status, 404, path);
  });
  await check(checks, 'the read API answers, and shows no local folders', async () => {
    const found = await send(target, '/v1/search?q=plan-project-skills&kind=skill&limit=1');
    same(found.status, 200, 'search');
    const id = found.json.results[0]?.id;
    if (!id) return;
    const skill = await send(target, `/v1/skills/${encodeURIComponent(id)}`);
    same([skill.status, skill.json?.tryIt], [200, null], 'skill');
  });
  return checks;
}

/** A caller that writes its own X-Forwarded-For is still one caller. Uses up this minute's requests. */
export async function checkLimit(target: Target, most: number): Promise<Check[]> {
  const checks: Check[] = [];
  await check(checks, 'one caller is limited, even with made-up addresses', async () => {
    for (let i = 0; i <= most; i += 1) {
      const { status, headers } = await rpc(target, 'tools/list', {}, { 'x-forwarded-for': `198.51.100.${i % 250}` });
      if (status === 429) return same(Number(headers['retry-after']) > 0, true, 'Retry-After');
      same(status, 200, `request ${i + 1}`);
    }
    throw new Error(`No refusal in ${most + 1} requests.`);
  });
  return checks;
}

// ---------------------------------------------------------------------------
// The rehearsal on this machine.

function der(tag: number, ...parts: Uint8Array[]): Buffer {
  const body = Buffer.concat(parts);
  const { length } = body;
  const size = length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}

/** A certificate for one day and one name, so that no key lies in the repository and no tool is needed. */
export function makeCertificate(host: string): { cert: string; key: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
  const algorithm = der(0x30, oid('2a8648ce3d040302'));
  const name = der(0x30, der(0x31, der(0x30, oid('550403'), der(0x0c, Buffer.from(host)))));
  const time = (ms: number) => der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
  const names = der(0x30, der(0x30, oid('551d11'), der(0x04, der(0x30, der(0x82, Buffer.from(host))))));
  const body = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    algorithm,
    name,
    der(0x30, time(Date.now() - 3_600_000), time(Date.now() + 86_400_000)),
    name,
    (publicKey as KeyObject).export({ type: 'spki', format: 'der' }),
    der(0xa3, names),
  );
  const signed = der(0x30, body, algorithm, der(0x03, Buffer.from([0]), sign('sha256', body, privateKey)));
  const lines = signed.toString('base64').match(/.{1,64}/g) as string[];
  return { cert: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string };
}

/** Forwards the same paths as deploy/Caddyfile, and replaces what the caller says about its address. */
async function startProxy(certificate: { cert: string; key: string }, ports: () => { mcp: number; api: number }): Promise<Server> {
  const server = createServer(certificate, (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    const port = path === '/mcp' ? ports().mcp : path.startsWith('/v1/') ? ports().api : null;
    if (port === null) return void res.writeHead(404).end();
    const onward = plainRequest({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress ?? '', connection: 'close' }, agent: false }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    onward.on('error', () => (res.headersSent ? res.destroy() : void res.writeHead(502).end()));
    req.pipe(onward);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

interface Host { child: ChildProcess; mcp: number; api: number; stopped: Promise<number | null> }

/** Starts serve.ts the way a service manager would. */
export async function startChild(settings: Record<string, string>): Promise<Host> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('DBG_')));
  const child = spawn(process.execPath, [SERVE], { env: { ...env, ...settings }, stdio: ['ignore', 'pipe', 'pipe'] });
  const stopped = new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)));
  let errors = '';
  child.stderr.on('data', (part) => { errors += part; });
  const first = await Promise.race([
    new Promise<string>((resolve) => createInterface({ input: child.stdout }).once('line', resolve)),
    stopped.then((code) => { throw new Error(`The servers stopped with code ${code}: ${errors.trim()}`); }),
  ]);
  const { mcp, api } = JSON.parse(first) as { mcp: string; api: string };
  return { child, mcp: Number(new URL(mcp).port), api: Number(new URL(api).port), stopped };
}

export async function rehearse(): Promise<Check[]> {
  const base = await mkdtemp(join(tmpdir(), 'dbg-staging-'));
  const data = join(base, 'catalog');
  const settings = (limit: number) => ({
    DBG_DATA: data, DBG_PUBLIC_HOST: HOST, DBG_MCP_PORT: '0', DBG_API_PORT: '0', DBG_TRUSTED_PROXIES: '127.0.0.1',
    DBG_CLIENT_REQUESTS_PER_MINUTE: String(limit), DBG_REQUESTS_PER_MINUTE: '100000', DBG_TRUST_FILE: join(base, 'no-trust.json'),
  });
  const checks: Check[] = [];
  const seed = await Registry.open(data, { write: true });
  await ingestSeed(seed, SEED_MANIFEST).finally(() => seed.close());

  let host = await startChild(settings(100_000));
  const certificate = makeCertificate(HOST);
  const proxy = await startProxy(certificate, () => host);
  const target: Target = { host: HOST, address: '127.0.0.1', port: (proxy.address() as AddressInfo).port, ca: certificate.cert };
  const total = async (query: string) => (await call(target, 'search_skills', { query })).total as number;
  try {
    checks.push(...(await checkTarget(target)));

    await check(checks, 'a refresh shows up without a restart or a failed call', async () => {
      same(await total('refreshed'), 0, 'before');
      const provider = new FixtureProvider({ id: 77, fullName: 'fixture/refresh' });
      provider.setBranch('main', provider.addCommit({ files: new Map([['skills/refreshed/SKILL.md', textBytes('---\nname: refreshed\ndescription: Added while the server runs.\n---\n\nBody.\n')]]), committedAt: '2026-12-01T00:00:00Z' }));
      let done = false;
      let calls = 0;
      const callers = Promise.all(Array.from({ length: 4 }, async () => {
        while (!done) {
          await call(target, 'search_skills', { query: 'debugging' });
          calls += 1;
        }
      }));
      callers.catch(() => undefined); // Reported below, once the refresh is over.
      const registry = await Registry.open(data, { write: true });
      await registry.ingestScan(await scanRepository({ provider, repository: 'fixture/refresh', ref: 'main' })).finally(() => registry.close());
      same(await total('refreshed'), 1, 'after');
      done = true;
      await callers;
      if (calls === 0) throw new Error('No call ran during the refresh.');
    });

    // Windows has no SIGTERM: a stop there is always at once.
    if (process.platform !== 'win32') {
      await check(checks, 'a stop answers the calls that are running', async () => {
        const running = Array.from({ length: 8 }, (_, id) => call(target, 'search_skills', { query: 'debugging' }, id));
        await running[0];
        host.child.kill('SIGTERM');
        const answered = (await Promise.allSettled(running)).filter((item) => item.status === 'fulfilled').length;
        same(await host.stopped, 0, 'exit code');
        // A call that had not reached the server yet gets 502 from the proxy.
        if (answered === 0) throw new Error('No call was answered.');
      });
    }

    await check(checks, 'the servers come back after they were killed', async () => {
      host.child.kill('SIGKILL');
      await host.stopped;
      same((await rpc(target, 'tools/list')).status, 502, 'while they are down');
      host = await startChild(settings(100_000));
      same(await total('refreshed'), 1, 'after');
    });

    await check(checks, 'a damaged catalog is not served, and a backup brings it back', async () => {
      const backup = join(base, 'backup');
      const damaged = join(base, 'damaged');
      // The order from docs/operations.md: the ledger first.
      await mkdir(backup);
      await cp(join(data, 'ledger.jsonl'), join(backup, 'ledger.jsonl'));
      await cp(join(data, 'objects'), join(backup, 'objects'), { recursive: true });
      await rename(data, damaged);
      await mkdir(data);
      await cp(join(damaged, 'ledger.jsonl'), join(data, 'ledger.jsonl'));
      const refused = await rpc(target, 'tools/call', { name: 'search_skills', arguments: { query: 'debugging' } });
      same(refused.json?.result?.isError, true, 'without its objects');
      if (refused.text.includes(base) || refused.text.includes('objects')) throw new Error('The error names files.');
      await rm(data, { recursive: true });
      await cp(backup, data, { recursive: true });
      same(await total('refreshed'), 1, 'after the restore');
      same(await readFile(join(data, 'ledger.jsonl'), 'utf8'), await readFile(join(damaged, 'ledger.jsonl'), 'utf8'), 'ledger');
    });

    host.child.kill('SIGKILL');
    await host.stopped;
    host = await startChild(settings(5));
    checks.push(...(await checkLimit(target, 5)));
  } finally {
    host.child.kill('SIGKILL');
    await host.stopped;
    proxy.closeAllConnections();
    proxy.close();
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
  }
  return checks;
}

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { url: { type: 'string' }, ca: { type: 'string' }, connect: { type: 'string' }, limits: { type: 'boolean' } } });
  let checks: Check[];
  if (values.url === undefined) {
    checks = await rehearse();
  } else {
    const url = new URL(values.url);
    if (url.protocol !== 'https:') throw new Error('--url needs an https:// address.');
    const connect = values.connect === undefined ? null : /^(.+):(\d+)$/.exec(values.connect);
    if (connect === null && values.connect !== undefined) throw new Error('--connect needs an address and a port, such as 127.0.0.1:8443.');
    const target: Target = { host: url.host, address: connect?.[1] ?? url.hostname, port: Number(connect?.[2] ?? (url.port || 443)), ca: values.ca ? await readFile(values.ca, 'utf8') : undefined };
    checks = await checkTarget(target);
    if (values.limits) checks.push(...(await checkLimit(target, 600)));
  }
  for (const { name, ok, detail } of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
  return checks.every((item) => item.ok) ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
