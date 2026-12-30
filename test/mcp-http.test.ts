import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startMcpHttp } from '../src/mcp/http.ts';
import { localContext, MODERN_VERSION } from '../src/mcp/server.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { Registry } from '../src/registry/store.ts';

const dir = await mkdtemp(join(tmpdir(), 'dbg-mcp-http-'));
process.env.DBG_TRUST_FILE = join(dir, 'no-trust.json');
{
  const registry = await Registry.open(join(dir, 'r'), { write: true });
  await ingestSeed(registry, SEED_MANIFEST);
  await registry.close();
}
let clock = 0;
const { server, url } = await startMcpHttp(localContext(join(dir, 'r')), { port: 0, publicHost: 'mcp.example.com', requestsPerMinute: 60, now: () => clock });
after(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
});

const meta = { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} };
const message = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: 7, method, params });
const modern = (method: string, name?: string) => ({ 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) });

/** node:http, because fetch does not let a test set Host. */
function post(body: unknown, headers: Record<string, string> = {}, options: { method?: string; path?: string } = {}): Promise<{ status: number; headers: Record<string, any>; json: any }> {
  return new Promise((resolve, reject) => {
    const req = request(new URL(options.path ?? '/mcp', url), { method: options.method ?? 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (part) => { text += part; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, json: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

test('current clients: headers repeat the body', async () => {
  clock += 60_000;
  const list = await post(message('tools/list', { _meta: meta }), modern('tools/list'));
  assert.deepEqual([list.status, list.json.result.tools.length, list.headers['content-type']], [200, 6, 'application/json']);
  const search = message('tools/call', { name: 'search_skills', arguments: { query: 'debugging' }, _meta: meta });
  assert.equal((await post(search, modern('tools/call', 'search_skills'))).json.result.isError, false);
  assert.equal((await post(search, modern('tools/call', `=?base64?${Buffer.from('search_skills').toString('base64')}?=`))).status, 200);

  for (const headers of [{}, { 'mcp-protocol-version': MODERN_VERSION }, modern('tools/list'), modern('tools/call'), modern('tools/call', 'get_skill_version'), { ...modern('tools/call', 'search_skills'), 'mcp-protocol-version': '2025-11-25' }]) {
    const refused = await post(search, headers as Record<string, string>);
    assert.deepEqual([refused.status, refused.json.error.code, refused.json.id], [400, -32020, 7]);
  }
  const unknown = await post(message('resources/list', { _meta: meta }), modern('resources/list'));
  assert.deepEqual([unknown.status, unknown.json.error.code], [404, -32601]);
  const future = { ...meta, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' };
  for (const params of [{ _meta: future }, {}]) {
    const refused = await post(message('tools/list', params), { ...modern('tools/list'), 'mcp-protocol-version': '2099-01-01' });
    assert.deepEqual([refused.status, refused.json.error.code, refused.json.error.data.supported], [400, -32022, [MODERN_VERSION]]);
  }
});

test('older clients work without a session', async () => {
  clock += 60_000;
  const hello = await post(message('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
  assert.deepEqual([hello.status, hello.json.result.protocolVersion, hello.headers['mcp-session-id']], [200, '2025-11-25', undefined]);
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { 'mcp-protocol-version': '2025-11-25' })).status, 202);
  assert.equal((await post(message('tools/list'), { 'mcp-protocol-version': '2025-11-25' })).json.result.tools.length, 6);
  assert.equal((await post(message('ping'))).status, 200);
});

test('other sites, hosts, methods, types, paths and sizes are refused', async () => {
  clock += 60_000;
  const list = message('tools/list', { _meta: meta });
  const status = async (headers: Record<string, string>, options = {}, body: unknown = list) => (await post(body, { ...modern('tools/list'), ...headers }, options)).status;
  assert.equal(await status({ host: 'evil.example' }), 403);
  assert.equal(await status({ host: 'mcp.example.com' }), 200);
  assert.equal(await status({ origin: 'https://evil.example' }), 403);
  assert.equal(await status({ origin: 'null' }), 403);
  assert.equal(await status({ origin: 'https://mcp.example.com' }), 200);
  assert.equal(await status({ 'content-type': 'text/plain' }), 415);
  assert.equal(await status({}, { path: '/mcp?x=1' }), 404);
  assert.equal(await status({}, { method: 'DELETE' }, ''), 405);
  assert.equal(await status({}, { method: 'GET' }, ''), 405);
  assert.equal(await status({}, {}, 'not json'), 400);
  assert.equal(await status({}, {}, '[]'), 400);
  assert.equal(await status({}, {}, 'null'), 400);
  assert.equal(await status({}, {}, JSON.stringify({ ...list, pad: 'x'.repeat(70_000) })), 413);
  await assert.rejects(startMcpHttp(localContext(dir), { port: 0, publicHost: 'https://x/' }), { code: 'invalid-input' });
});

test('the rate limit covers all clients and ends after a minute', async () => {
  clock += 60_000;
  const list = message('tools/list', { _meta: meta });
  for (let i = 0; i < 60; i += 1) assert.equal((await post(list, modern('tools/list'))).status, 200);
  clock += 20_000;
  const refused = await post(list, modern('tools/list'));
  assert.deepEqual([refused.status, refused.headers['retry-after']], [429, '40']);
  clock += 40_000;
  assert.equal((await post(list, modern('tools/list'))).status, 200);
});
