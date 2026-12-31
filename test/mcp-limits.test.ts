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
