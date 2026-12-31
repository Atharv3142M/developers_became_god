#!/usr/bin/env node
// Runs the MCP server, and the read API if asked, on a machine that serves
// other people. Every setting is an environment variable. See docs/hosting.md.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from '../registry/server.ts';
import { ScanError, toSafeError } from '../scanner/errors.ts';
import type { GateOptions } from './gate.ts';
import { startMcpHttp, type Started } from './http.ts';
import { localContext } from './server.ts';

const NAMES = [
  'DBG_DATA', 'DBG_PUBLIC_HOST', 'DBG_LISTEN', 'DBG_MCP_PORT', 'DBG_API_PORT', 'DBG_TRUSTED_PROXIES', 'DBG_REQUESTS_PER_MINUTE',
  'DBG_CLIENT_REQUESTS_PER_MINUTE', 'DBG_MAX_CONCURRENT', 'DBG_REQUEST_TIMEOUT_SECONDS', 'DBG_STOP_SECONDS', 'DBG_LOG',
  // Read elsewhere.
  'DBG_TRUST_FILE', 'DBG_CACHE_DIR',
];

export interface HostSettings {
  data: string;
  listen: string;
  mcpPort: number;
  apiPort: number | null;
  stopMs: number;
  gate: GateOptions & { publicHost: string };
}

/** Refuses a name it doesn't know, so that a misspelt limit is not a missing limit. */
export function readSettings(env: Record<string, string | undefined>): HostSettings {
  const given = (name: string): string | undefined => env[name]?.trim() || undefined;
  const wrong = (message: string) => new ScanError('invalid-input', message);
  for (const name of Object.keys(env)) if (name.startsWith('DBG_') && !NAMES.includes(name)) throw wrong(`${name} is not a setting. The settings are ${NAMES.join(', ')}.`);
  const need = (name: string): string => {
    const value = given(name);
    if (value === undefined) throw wrong(`Set ${name}.`);
    return value;
  };
  const number = <T extends number | undefined>(name: string, min: number, max: number, fallback: T): number | T => {
    const value = given(name);
    if (value === undefined) return fallback;
    if (!/^\d{1,7}$/.test(value) || Number(value) < min || Number(value) > max) throw wrong(`${name} must be a whole number from ${min} to ${max}.`);
    return Number(value);
  };
  const log = given('DBG_LOG') ?? 'off';
  if (log !== 'on' && log !== 'off') throw wrong('DBG_LOG must be on or off.');
  const trustedProxies = (given('DBG_TRUSTED_PROXIES') ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  if (trustedProxies.length === 0 && given('DBG_CLIENT_REQUESTS_PER_MINUTE') !== undefined) {
    throw wrong('DBG_CLIENT_REQUESTS_PER_MINUTE needs DBG_TRUSTED_PROXIES. Without it every request seems to come from the proxy.');
  }
  const mcpPort = number('DBG_MCP_PORT', 0, 65_535, 8787);
  const apiPort = number('DBG_API_PORT', 0, 65_535, undefined) ?? null;
  if (apiPort !== null && apiPort !== 0 && apiPort === mcpPort) throw wrong('DBG_MCP_PORT and DBG_API_PORT must differ.');
  return {
    data: need('DBG_DATA'),
    listen: given('DBG_LISTEN') ?? '127.0.0.1',
    mcpPort,
    apiPort,
    stopMs: number('DBG_STOP_SECONDS', 0, 300, 8) * 1000,
    gate: {
      publicHost: need('DBG_PUBLIC_HOST'),
      trustedProxies,
      requestsPerMinute: number('DBG_REQUESTS_PER_MINUTE', 1, 1_000_000, 600),
      ...(trustedProxies.length > 0 ? { clientRequestsPerMinute: number('DBG_CLIENT_REQUESTS_PER_MINUTE', 1, 1_000_000, 60) } : {}),
      maxConcurrent: number('DBG_MAX_CONCURRENT', 1, 10_000, 100),
      requestTimeoutMs: number('DBG_REQUEST_TIMEOUT_SECONDS', 1, 300, 10) * 1000,
      ...(log === 'on' ? { log: (line: string) => void process.stdout.write(`${line}\n`) } : {}),
    },
  };
}

/** Starts what the settings ask for. The limits count for each of the two servers. */
export async function startHost(settings: HostSettings): Promise<{ mcp: string; api: string | null; close: () => Promise<void> }> {
  const context = localContext(settings.data);
  await context(); // Fail now, not on the first request.
  const running: Array<Pick<Started, 'close'>> = [];
  const close = async (): Promise<void> => void (await Promise.all(running.map((item) => item.close(settings.stopMs))));
  try {
    const mcp = await startMcpHttp(context, { ...settings.gate, port: settings.mcpPort, listen: settings.listen });
    running.push(mcp);
    if (settings.apiPort === null) return { mcp: mcp.url, api: null, close };
    const api = await startServer(async () => (await context()).query, { ...settings.gate, port: settings.apiPort, host: settings.listen });
    running.push(api);
    return { mcp: mcp.url, api: api.url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function main(): Promise<void> {
  const { mcp, api, close } = await startHost(readSettings(process.env));
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      // A second signal does not wait.
      if (stopping) process.exit(1);
      stopping = true;
      void close().then(() => process.exit(0));
    });
  }
  process.stdout.write(`${JSON.stringify({ started: true, mcp, api })}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await main().catch((error: unknown) => {
    const busy = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
    process.stderr.write(`dbg-skills: ${busy ? 'a port is already in use' : toSafeError(error).message}\n`);
    process.exitCode = 1;
  });
}
