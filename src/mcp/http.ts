// The MCP server over HTTP, for running behind a TLS proxy. It listens on
// loopback only and keeps nothing between requests: no sessions, no streams.
// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ScanError } from '../scanner/errors.ts';
import { LEGACY_VERSIONS, McpServer, MODERN_VERSION, type ContextSource } from './server.ts';

const PATH = '/mcp';
const MAX_BODY = 64 * 1024;
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

export interface HttpOptions {
  port: number;
  /** The public name the proxy forwards, such as `mcp.example.com`. */
  publicHost?: string;
  /** For all clients together. Limits per client belong in the proxy, which knows their address. */
  requestsPerMinute?: number;
  now?: () => number;
}

export async function startMcpHttp(context: ContextSource, options: HttpOptions): Promise<{ server: Server; url: string }> {
  const publicHost = options.publicHost?.toLowerCase();
  if (publicHost !== undefined && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(publicHost)) {
    throw new ScanError('invalid-input', 'The public host is a name such as mcp.example.com, without https:// or a path.');
  }
  const limit = options.requestsPerMinute ?? 600;
  const now = options.now ?? Date.now;
  let windowStart = now();
  let used = 0;

  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000, keepAliveTimeout: 5_000, maxHeaderSize: 8 * 1024 }, (req, res) => {
    answer(req, res).catch(() => send(res, 500, failure(-32603, 'Unexpected failure in dbg-skills.')));
  });
  server.maxConnections = 200;

  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const host = (req.headers.host ?? '').toLowerCase();
    if (host !== publicHost && !LOOPBACK.test(host)) return send(res, 403, failure(-32600, 'Unknown host.'));
    // Browsers send Origin. A page on another site must not reach this server.
    const { origin } = req.headers;
    if (origin !== undefined && origin.toLowerCase() !== `https://${publicHost}`) return send(res, 403, failure(-32600, 'This origin is not allowed.'));
    if (req.url !== PATH) return send(res, 404, null);
    if (req.method !== 'POST') return send(res, 405, null, { allow: 'POST' });
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return send(res, 415, failure(-32600, 'Send application/json.'));

    if (now() - windowStart >= 60_000) {
      windowStart = now();
      used = 0;
    }
    used += 1;
    if (used > limit) return send(res, 429, failure(-32600, 'Too many requests.'), { 'retry-after': String(Math.max(1, Math.ceil((windowStart + 60_000 - now()) / 1000))) });

    const body = await read(req);
    if (body === null) return send(res, 413, failure(-32600, 'The message is too large.'), { connection: 'close' });
    const refusal = checkHeaders(req, body);
    if (refusal) return send(res, 400, refusal);
    const legacy = req.headers['mcp-protocol-version'] !== MODERN_VERSION;
    const reply = await new McpServer(context, legacy).handle(body);
    if (reply === null) return send(res, 202, null);
    const code = reply.error?.code;
    send(res, code === -32601 && !legacy ? 404 : code === -32700 || code === -32600 || code === -32022 ? 400 : 200, reply);
  };

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  return { server, url: `http://127.0.0.1:${port}${PATH}` };
}

/** The headers must repeat what the body says, so that a proxy and this server can't disagree. */
function checkHeaders(req: IncomingMessage, body: string): object | null {
  let message: any;
  try {
    message = JSON.parse(body);
  } catch {
    return null; // The server reports this.
  }
  const id = typeof message?.id === 'string' || Number.isInteger(message?.id) ? (message.id as string | number) : undefined;
  const header = req.headers['mcp-protocol-version'];
  const version = message?.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  if (version === undefined && (header === undefined || LEGACY_VERSIONS.includes(String(header)))) return null;
  const mismatch = (name: string) => failure(-32020, `Header mismatch: ${name} is missing or differs from the body.`, id);
  if (version === undefined && header !== MODERN_VERSION) {
    return failure(-32022, 'Unsupported protocol version.', id, { requested: String(header).slice(0, 100), supported: [MODERN_VERSION] });
  }
  if (header !== version) return mismatch('MCP-Protocol-Version');
  if (version !== MODERN_VERSION) return null; // The server reports this.
  if (req.headers['mcp-method'] !== message.method) return mismatch('Mcp-Method');
  if (message.method === 'tools/call' && decoded(req.headers['mcp-name']) !== message.params.name) return mismatch('Mcp-Name');
  return null;
}

function decoded(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  const encoded = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(text ?? '');
  return encoded ? Buffer.from(encoded[1], 'base64').toString('utf8') : text;
}

async function read(req: IncomingMessage): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > MAX_BODY) return null;
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts).toString('utf8');
}

function failure(code: number, message: string, id?: string | number, data?: unknown): object {
  return { jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message, ...(data === undefined ? {} : { data }) } };
}

function send(res: ServerResponse, status: number, body: object | null, headers: Record<string, string> = {}): void {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(body ? { 'content-type': 'application/json' } : {}),
    ...headers,
  });
  res.end(body ? JSON.stringify(body) : undefined);
}
