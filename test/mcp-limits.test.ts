// What the HTTP server has to hold behind a proxy: limits, timeouts, health and logs.

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request, type Server } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startMcpHttp, type HttpOptions } from '../src/mcp/http.ts';
import { localContext, MODERN_VERSION, type ContextSource } from '../src/mcp/server.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { CatalogQuery } from '../src/registry/query.ts';
import { startServer, type ServeOptions } from '../src/registry/server.ts';
import { Registry } from '../src/registry/store.ts';

const dir = await mkdtemp(join(tmpdir(), 'dbg-mcp-limits-'));
const data = join(dir, 'r');
process.env.DBG_TRUST_FILE = join(dir, 'no-trust.json');
{
  const registry = await Registry.open(data, { write: true });
  await ingestSeed(registry, SEED_MANIFEST);
  await registry.close();
}
const servers: Server[] = [];
after(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await rm(dir, { recursive: true, force: true });
});

async function start(options: Partial<HttpOptions> = {}, context: ContextSource = localContext(data)) {
  const started = await startMcpHttp(context, { port: 0, ...options });
  servers.push(started.server);
  return started;
}

const meta = { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} };
const message = (method: string, params: object = { _meta: meta }) => ({ jsonrpc: '2.0', id: 7, method, params });
const modern = (method: string, name?: string) => ({ 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) });

interface Answer { status: number; headers: Record<string, any>; text: string; json: any }

function send(url: string, body: unknown, headers: Record<string, string> = {}, options: { method?: string; path?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(new URL(options.path ?? '/mcp', url), { method: options.method ?? 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (part) => { text += part; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: text.startsWith('{') ? JSON.parse(text) : null }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}
const list = (url: string, headers: Record<string, string> = {}) => send(url, message('tools/list'), { ...modern('tools/list'), ...headers });
const callTool = (url: string, name: string, args: object, headers: Record<string, string> = {}) =>
  send(url, message('tools/call', { name, arguments: args, _meta: meta }), { ...modern('tools/call', name), ...headers });

test('without a public name no page on any site gets in', async () => {
  const { url } = await start();
  assert.equal((await list(url, { origin: 'https://undefined' })).status, 403);
  assert.equal((await list(url)).status, 200);
});

test('a request without the client capabilities is refused with 400', async () => {
  const { url } = await start();
  const refused = await send(url, message('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION } }), modern('tools/list'));
  assert.deepEqual([refused.status, refused.json.error.code, refused.json.id], [400, -32602, 7]);
});

test('a session id from an older client is ignored and never sent back', async () => {
  const { url } = await start();
  const answer = await send(url, message('tools/list', {}), { 'mcp-protocol-version': '2025-11-25', 'mcp-session-id': 'abc', 'last-event-id': '1' });
  assert.deepEqual([answer.status, answer.headers['mcp-session-id']], [200, undefined]);
});

test('a body far over the limit still gets an answer', async () => {
  const { url } = await start();
  const refused = await send(url, 'x'.repeat(900_000));
  assert.deepEqual([refused.status, refused.headers.connection], [413, 'close']);
  assert.equal((await list(url)).status, 200);
});

test('a problem with the catalog does not name files on the server', async () => {
  process.env.DBG_TRUST_FILE = join(dir, 'secret-folder', 'trust.json');
  const broken = join(dir, 'broken-trust.json');
  await writeFile(broken, '{');
  process.env.DBG_TRUST_FILE = broken;
  try {
    const { url } = await start();
    const answer = await callTool(url, 'search_skills', { query: 'debugging' });
    assert.equal(answer.json.result.isError, true);
    assert.ok(!answer.text.includes('broken-trust'), answer.text);
    assert.doesNotMatch(answer.text, /trust init/);
  } finally {
    process.env.DBG_TRUST_FILE = join(dir, 'no-trust.json');
  }
});

/** Writes bytes and gives what came back once the server closes the connection. */
function trickle(url: string, first: string): Promise<{ text: string; ms: number }> {
  return new Promise((resolve) => {
    const began = Date.now();
    const socket = connect(Number(new URL(url).port), '127.0.0.1', () => socket.write(first));
    let text = '';
    socket.on('data', (part) => { text += part; });
    socket.on('error', () => undefined);
    socket.on('close', () => resolve({ text, ms: Date.now() - began }));
  });
}

test('slow headers, slow bodies and silent connections are closed in time', async () => {
  const { url } = await start({ requestTimeoutMs: 500 });
  const head = 'POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n';
  for (const first of [head, `${head}Content-Length: 100\r\n\r\n{`, '']) {
    const { text, ms } = await trickle(url, first);
    assert.match(text, /^HTTP\/1\.1 408 /);
    assert.ok(ms < 5_000, `closed after ${ms} ms`);
  }
});

test('each client has its own limit, and only a trusted proxy can name the client', async () => {
  let now = 0;
  const options = { requestsPerMinute: 100, clientRequestsPerMinute: 2, now: () => now };
  const statuses = async (url: string, ...forwarded: string[]) => {
    const found: number[] = [];
    for (const value of forwarded) found.push((await list(url, { 'x-forwarded-for': value })).status);
    return found;
  };
  const { url } = await start({ ...options, trustedProxies: ['127.0.0.1', '10.0.0.0/8'] });
  assert.deepEqual(await statuses(url, '192.0.2.1', '192.0.2.1', '192.0.2.1', '192.0.2.2'), [200, 200, 429, 200]);
  // The client wrote what is on the left. The proxies in the trusted range are passed over.
  assert.deepEqual(await statuses(url, '203.0.113.9, 192.0.2.1', '192.0.2.1, 10.1.2.3', '::ffff:192.0.2.1'), [429, 429, 429]);
  // One IPv6 /64 is one client.
  assert.deepEqual(await statuses(url, '2001:db8:0:1::1', '2001:DB8::1:0:0:0:2', '2001:db8:0:1:ffff::3', '2001:db8:0:2::1'), [200, 200, 429, 200]);
  now += 60_000;
  assert.deepEqual(await statuses(url, '192.0.2.1'), [200]);
  // What can't be read counts for the proxy itself.
  assert.deepEqual(await statuses(url, 'junk', '', 'unknown, junk'), [200, 200, 429]);

  const untrusting = await start(options);
  assert.deepEqual(await statuses(untrusting.url, '192.0.2.1', '192.0.2.2', '192.0.2.3'), [200, 200, 429]);
});

test('a client over its own limit does not use up the limit for all', async () => {
  const { url } = await start({ requestsPerMinute: 3, clientRequestsPerMinute: 1, trustedProxies: ['127.0.0.1'], now: () => 0 });
  const from = async (client: string) => (await list(url, { 'x-forwarded-for': client })).status;
  assert.deepEqual([await from('192.0.2.1'), await from('192.0.2.1'), await from('192.0.2.1')], [200, 429, 429]);
  assert.deepEqual([await from('192.0.2.2'), await from('192.0.2.3'), await from('192.0.2.4')], [200, 200, 429]);
});

test('settings that would open more than was meant are refused', async () => {
  for (const options of [
    { listen: '0.0.0.0' },
    { listen: 'example.com', publicHost: 'mcp.example.com' },
    { trustedProxies: ['10.0.0.0/0'] },
    { trustedProxies: ['10.0.0.0/33'] },
    { trustedProxies: ['proxy'] },
    { trustedProxies: ['10.0.0.0/8/8'] },
    { requestsPerMinute: undefined, clientRequestsPerMinute: 5 },
  ]) await assert.rejects(start(options), { code: 'invalid-input' }, JSON.stringify(options));
});

/** A catalog that answers only when the test lets it. */
function held(): { context: ContextSource; open: () => void; waiting: () => number } {
  const real = localContext(data);
  let open = (): void => undefined;
  let waiting = 0;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  return { context: async () => { waiting += 1; await gate; return real(); }, open, waiting: () => waiting };
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 500 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), 'the condition was never met');
};

test('requests over the number answered at one time get 503, and places are given back', async () => {
  const { context, open, waiting } = held();
  const { url } = await start({ maxConcurrent: 2 }, context);
  const running = [callTool(url, 'search_skills', { query: 'debugging' }), callTool(url, 'search_skills', { query: 'debugging' })];
  await until(() => waiting() === 2);
  const refused = await list(url);
  assert.deepEqual([refused.status, refused.headers['retry-after']], [503, '1']);
  open();
  assert.deepEqual((await Promise.all(running)).map((answer) => answer.status), [200, 200]);
  assert.equal((await list(url)).status, 200);
});

test('close lets a running call end, refuses new ones, and cuts what takes too long', async () => {
  const first = held();
  const started = await start({}, first.context);
  const running = callTool(started.url, 'search_skills', { query: 'debugging' });
  await until(() => first.waiting() === 1);
  const closed = started.close(5_000);
  await assert.rejects(list(started.url));
  first.open();
  const answer = await running;
  assert.deepEqual([answer.status, answer.json.result.isError], [200, false]);
  const answered = Date.now();
  await closed;
  assert.ok(Date.now() - answered < 2_000, 'a connection that is kept alive does not hold up the stop');

  const second = held();
  const stuck = await start({}, second.context);
  const cut = assert.rejects(callTool(stuck.url, 'search_skills', { query: 'debugging' }));
  await until(() => second.waiting() === 1);
  await stuck.close(50);
  await cut;
  second.open();
});

test('health says that the process runs, readiness that the catalog can be read', async () => {
  const get = (url: string, path: string, method = 'GET') => send(url, '', {}, { method, path });
  const good = await start({ requestsPerMinute: 1, now: () => 0 });
  for (const [path, status] of [['/healthz', 'ok'], ['/readyz', 'ready']]) {
    // Checks are not counted, so they can't use up the limit.
    for (let i = 0; i < 3; i += 1) assert.deepEqual([(await get(good.url, path)).status, (await get(good.url, path)).json], [200, { status }]);
    assert.equal((await get(good.url, path, 'HEAD')).text, '');
    assert.equal((await get(good.url, path, 'POST')).status, 404);
  }
  const missing = await start({}, localContext(join(dir, 'no-such-catalog')));
  assert.equal((await get(missing.url, '/healthz')).status, 200);
  const unready = await get(missing.url, '/readyz');
  assert.deepEqual([unready.status, unready.text], [503, '{"status":"unavailable"}']);
});

test('many readiness checks open the catalog once a second', async () => {
  let now = 0;
  let opened = 0;
  const { url } = await start({ now: () => now }, async () => { opened += 1; throw new Error('no'); });
  await Promise.all(Array.from({ length: 10 }, () => send(url, '', {}, { method: 'GET', path: '/readyz' })));
  assert.equal(opened, 1);
  now += 1_000;
  await send(url, '', {}, { method: 'GET', path: '/readyz' });
  assert.equal(opened, 2);
});

test('the log has one line for each request and nothing private', async () => {
  const lines: string[] = [];
  const { url } = await start({ log: (line) => lines.push(line), trustedProxies: ['127.0.0.1'], now: () => 0 });
  await callTool(url, 'search_skills', { query: 'private-words' }, { 'x-forwarded-for': '192.0.2.77', authorization: 'Bearer private-token' });
  await list(url, { 'x-forwarded-for': '2001:db8:1:2:3::4' });
  await callTool(url, 'private-tool', {}, { 'x-forwarded-for': 'private-address' });
  await send(url, message('private-method'), modern('private-method'));
  await send(url, '', {}, { method: 'GET', path: '/private-path' });
  await until(() => lines.length === 5);
  assert.doesNotMatch(lines.join('\n'), /private|192\.0\.2\.77|3::4|\n\n/);
  const entries = lines.map((line) => JSON.parse(line));
  assert.deepEqual(entries[0], { time: '1970-01-01T00:00:00.000Z', route: 'mcp', rpc: 'tools/call', tool: 'search_skills', status: 200, complete: true, ms: 0, client: '192.0.2.0/24' });
  assert.deepEqual(entries.slice(1).map(({ route, rpc, tool, status, client }) => [route, rpc, tool, status, client]), [
    ['mcp', 'tools/list', undefined, 200, '2001:db8:1::/48'],
    ['mcp', 'tools/call', undefined, 200, '127.0.0.0/24'],
    ['mcp', undefined, undefined, 404, '127.0.0.0/24'],
    ['other', undefined, undefined, 404, '127.0.0.0/24'],
  ]);
});

test('an answer over the size limit is replaced by an error with the same id', async () => {
  const { url } = await start({ maxAnswerBytes: 2_000 });
  const answer = await callTool(url, 'search_skills', { query: 'debugging' });
  assert.deepEqual([answer.status, answer.json.id, answer.json.error.code], [200, 7, -32603]);
  assert.ok(answer.text.length < 2_000);
});

test('calls that arrive together share one reading of the catalog', async () => {
  const source = localContext(data);
  const contexts = await Promise.all(Array.from({ length: 20 }, () => source()));
  assert.equal(new Set(contexts.map((context) => context.query)).size, 1);
});

test('fifty clients at once each get their own answer', async () => {
  const { url } = await start();
  const answers = await Promise.all(Array.from({ length: 50 }, (_, index) => send(url, { ...message('tools/call', { name: 'search_skills', arguments: { query: 'debugging', limit: 1 + (index % 3) }, _meta: meta }), id: index }, modern('tools/call', 'search_skills'))));
  answers.forEach((answer, index) => assert.deepEqual([answer.json.id, answer.json.result.structuredContent.results.length], [index, 1 + (index % 3)]));
});

const PUBLIC = { publicHost: 'catalog.example.com' };

async function startApi(options: ServeOptions = {}) {
  const started = await startServer(async () => (await localContext(data)()).query, { port: 0, ...options });
  servers.push(started.server);
  return started;
}
const get = (url: string, path: string, headers: Record<string, string> = {}) => send(url, '', headers, { method: 'GET', path });

test('the public read API shows no folders of its machine', async () => {
  const query = new CatalogQuery(await Registry.open(data));
  const plan = query.search('plan project skills').results.find((hit) => hit.name === 'plan-project-skills');
  assert.ok(plan);
  const path = `/v1/skills/${encodeURIComponent(plan.id)}`;
  const local = await get((await startApi()).url, path);
  assert.ok(local.json.tryIt, 'the local page has steps for this skill');
  const shown = await get((await startApi(PUBLIC)).url, path, { host: 'catalog.example.com' });
  assert.deepEqual([shown.status, shown.json.tryIt], [200, null]);
  assert.ok(!shown.text.includes(JSON.stringify(local.json.tryIt.pluginDir).slice(1, -1)));
});

test('the public read API has host checks, limits, health and an orderly stop', async () => {
  const { url, close } = await startApi({ ...PUBLIC, requestsPerMinute: 2, now: () => 0 });
  const host = { host: 'catalog.example.com' };
  assert.deepEqual([(await get(url, '/v1/sources', { host: 'evil.example' })).json.error, (await get(url, '/readyz')).json], [{ code: 'forbidden-host', message: 'Unknown host.' }, { status: 'ready' }]);
  assert.deepEqual([(await get(url, '/v1/sources', host)).status, (await get(url, '/', host)).status], [200, 200]);
  const refused = await get(url, '/v1/sources', host);
  assert.deepEqual([refused.status, refused.json.error.code, refused.headers['retry-after']], [429, 'rate-limited', '60']);
  await close(1_000);
  await assert.rejects(get(url, '/healthz'));
  await assert.rejects(startApi({ host: '0.0.0.0' }), { code: 'invalid-input' });
});

test('the local read API has no request limit', async () => {
  const { url } = await startApi({ now: () => 0 });
  for (let i = 0; i < 1_300; i += 1) assert.equal((await get(url, '/app.css')).status, 200);
});
