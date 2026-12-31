// The MCP server over HTTP, for running behind a TLS proxy. It listens on
// loopback unless told otherwise and keeps nothing between requests: no
// sessions, no streams.
// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ScanError } from '../scanner/errors.ts';
import { checkListen, Gate, timeouts, type Entry, type GateOptions } from './gate.ts';
import { LEGACY_VERSIONS, McpServer, MODERN_VERSION, type ContextSource } from './server.ts';
import { TOOLS } from './tools.ts';

const PATH = '/mcp';
const MAX_BODY = 64 * 1024;
/** Closing while a client still sends can lose the answer, so this much of a body that is too large is read and dropped. */
const MAX_DROPPED = 2 * 1024 * 1024;
const MAX_ANSWER = 1024 * 1024;
const METHODS = ['initialize', 'notifications/initialized', 'ping', 'server/discover', 'tools/call', 'tools/list'];

export interface HttpOptions extends GateOptions {
  port: number;
  /** The address to listen on. The default is 127.0.0.1. */
  listen?: string;
  /** The largest answer in bytes. */
  maxAnswerBytes?: number;
}

export interface Started {
  server: Server;
  url: string;
  /** Lets running requests end, then stops. */
  close: (graceMs?: number) => Promise<void>;
}

export async function startMcpHttp(source: ContextSource, options: HttpOptions): Promise<Started> {
  const listen = options.listen ?? '127.0.0.1';
  const gate = new Gate({ requestsPerMinute: 600, maxConcurrent: 100, ...options });
  checkListen(listen, gate.publicHost);
  const maxAnswer = options.maxAnswerBytes ?? MAX_ANSWER;
  // The messages behind this name files on the server and commands for its owner.
  const context: ContextSource = () => source().catch(() => {
    throw new ScanError('not-found', 'The catalog is not available right now. Try again later.');
  });

  const server = createServer({ ...timeouts(options), maxHeaderSize: 8 * 1024 }, (req, res) => {
    answer(req, res).catch(() => send(res, 500, failure(-32603, 'Unexpected failure in dbg-skills.')));
  });
  server.maxConnections = 200;
  // Ends a connection whose client stopped reading or writing.
  server.timeout = 30_000;

  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (gate.closing) res.setHeader('connection', 'close');
    if (await gate.health(req, res, source)) return;
    const entry = gate.watch(req, res, { route: req.url === PATH ? 'mcp' : 'other' });
    if (!gate.knownHost(req)) return send(res, 403, failure(-32600, 'Unknown host.'));
    // Browsers send Origin. A page on another site must not reach this server.
    if (!gate.knownOrigin(req)) return send(res, 403, failure(-32600, 'This origin is not allowed.'));
    if (req.url !== PATH) return send(res, 404, null);
    if (req.method !== 'POST') return send(res, 405, null, { allow: 'POST' });
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return send(res, 415, failure(-32600, 'Send application/json.'));
    const refused = gate.refuse(req);
    if (refused) return send(res, refused.status, failure(-32600, refused.message), { 'retry-after': refused.retryAfter });

    const body = await read(req);
    if (body === null) return send(res, 413, failure(-32600, 'The message is too large.'), { connection: 'close' });
    const refusal = checkHeaders(req, body, entry);
    if (refusal) return send(res, 400, refusal);
    const legacy = req.headers['mcp-protocol-version'] !== MODERN_VERSION;
    const reply = await new McpServer(context, legacy).handle(body);
    if (reply === null) return send(res, 202, null);
    if (Buffer.byteLength(JSON.stringify(reply)) > maxAnswer) return send(res, 200, failure(-32603, 'The answer is too large. Ask for less.', reply.id));
    const code = reply.error?.code;
    send(res, code === -32601 && !legacy ? 404 : code === -32700 || code === -32600 || code === -32022 ? 400 : 200, reply);
  };

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, listen, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  return { server, url: `http://${listen.includes(':') ? `[${listen}]` : listen}:${port}${PATH}`, close: (graceMs) => gate.close(server, graceMs) };
}

/** The headers must repeat what the body says, so that a proxy and this server can't disagree. */
function checkHeaders(req: IncomingMessage, body: string, entry: Entry): object | null {
  let message: any;
  try {
    message = JSON.parse(body);
  } catch {
    return null; // The server reports this.
  }
  // Only names that this server knows go into the log.
  if (METHODS.includes(message?.method)) entry.rpc = message.method;
  if (entry.rpc === 'tools/call') entry.tool = TOOLS.find((tool) => tool.name === message.params?.name)?.name;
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
  const capabilities = message.params._meta['io.modelcontextprotocol/clientCapabilities'];
  if (typeof capabilities !== 'object' || capabilities === null) return failure(-32602, '_meta needs io.modelcontextprotocol/clientCapabilities.', id);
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
    if (size > MAX_DROPPED) return null;
    if (size > MAX_BODY) parts.length = 0;
    else parts.push(part as Buffer);
  }
  return size > MAX_BODY ? null : Buffer.concat(parts).toString('utf8');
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
