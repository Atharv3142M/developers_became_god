// The settings for hosting, and the whole rehearsal on this machine.

import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readSettings } from '../src/mcp/serve.ts';
import { makeCertificate, rehearse, startChild } from '../scripts/staging-check.ts';

const NEEDED = { DBG_DATA: '/data', DBG_PUBLIC_HOST: 'mcp.example.com' };

test('the settings have careful defaults', () => {
  const { gate, ...rest } = readSettings({ ...NEEDED, PATH: '/bin', DBG_API_PORT: '' });
  assert.deepEqual(rest, { data: '/data', listen: '127.0.0.1', mcpPort: 8787, apiPort: null, stopMs: 8_000 });
  assert.deepEqual(gate, { publicHost: 'mcp.example.com', trustedProxies: [], requestsPerMinute: 600, maxConcurrent: 100, requestTimeoutMs: 10_000 });
  const behind = readSettings({ ...NEEDED, DBG_TRUSTED_PROXIES: '10.0.0.0/8, 127.0.0.1', DBG_LOG: 'on' }).gate;
  assert.deepEqual([behind.trustedProxies, behind.clientRequestsPerMinute, typeof behind.log], [['10.0.0.0/8', '127.0.0.1'], 60, 'function']);
});

test('a wrong setting is refused, and the message names it', () => {
  for (const [name, value] of [
    ['DBG_DATA', ''], ['DBG_PUBLIC_HOST', ' '], ['DBG_MCP_PORT', '70000'], ['DBG_REQUESTS_PER_MINUTE', '0'], ['DBG_REQUESTS_PER_MINUTE', '1e3'],
    ['DBG_MAX_CONCURRENT', '-1'], ['DBG_LOG', 'yes'], ['DBG_REQUEST_PER_MINUTE', '5'], ['DBG_CLIENT_REQUESTS_PER_MINUTE', '5'], ['DBG_API_PORT', '8787'],
  ]) assert.throws(() => readSettings({ ...NEEDED, [name]: value }), { code: 'invalid-input', message: new RegExp(name) }, `${name}=${value}`);
});

test('the servers do not start without a catalog, or on an open address without a proxy name', async () => {
  const settings = { DBG_DATA: fileURLToPath(new URL('./no-such-catalog', import.meta.url)), DBG_PUBLIC_HOST: 'mcp.example.com', DBG_MCP_PORT: '0' };
  await assert.rejects(startChild(settings), /code 1: dbg-skills: There is no local catalog/);
  await assert.rejects(startChild({ DBG_DATA: 'x' }), /code 1: dbg-skills: Set DBG_PUBLIC_HOST/);
});

test('the certificate for the rehearsal is valid for its name only', () => {
  const certificate = new X509Certificate(makeCertificate('mcp.example.com').cert);
  assert.equal(certificate.checkHost('mcp.example.com'), 'mcp.example.com');
  assert.equal(certificate.checkHost('other.example.com'), undefined);
  assert.ok(certificate.verify(certificate.publicKey));
});

test('the hosted setup works behind TLS, through a refresh, restarts and a restore', { timeout: 120_000 }, async () => {
  const checks = await rehearse();
  assert.deepEqual(checks.filter((check) => !check.ok), []);
  assert.equal(checks.length, process.platform === 'win32' ? 11 : 12);
});

test('the containers are pinned, locked down and given only known settings', async () => {
  const read = (name: string) => readFile(new URL(`../deploy/${name}`, import.meta.url), 'utf8');
  const [compose, dockerfile, ignore] = await Promise.all([read('compose.yaml'), read('Dockerfile'), read('Dockerfile.dockerignore')]);
  for (const [, image] of `${compose}\n${dockerfile}`.matchAll(/^(?:FROM| +image:) +(\S+)/gm)) assert.match(image, /^dbg-host$|@sha256:[0-9a-f]{64}$/);
  assert.equal(compose.match(/^ {4}<<: \*locked$/gm)?.length, 3, 'every service');
  assert.match(ignore, /^\*$/m, 'nothing is copied unless it is named');
  const app = /^ {2}app:\n([\s\S]*?)\n\n/m.exec(compose)?.[1] ?? '';
  const settings = Object.fromEntries([...app.matchAll(/^ {6}(DBG_\w+): '?([^'\n]*)'?$/gm)].map(([, name, value]) => [name, value.replace(/^\$\{\w+:-(\w+)\}$/, '$1').replace(/^\$\{.*\}$/, 'mcp.example.com')]));
  assert.equal(readSettings(settings).gate.trustedProxies?.[0], /subnet: (\S+)/.exec(compose)?.[1].replace(/[ }\]]+$/, ''));
});
