// What the MCP server and the read API share when they stand behind a proxy:
// host names, limits, health checks, a request log and an orderly stop.

import type { IncomingMessage, Server, ServerOptions, ServerResponse } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { ScanError } from '../scanner/errors.ts';

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const LOOPBACK_ADDRESS = new Set(['127.0.0.1', '::1', 'localhost']);
const MINUTE = 60_000;
const READY_FOR = 1_000;

export interface GateOptions {
  /** The public name the proxy forwards, such as `mcp.example.com`. */
  publicHost?: string;
  /** For all clients together. No limit when it is missing. */
  requestsPerMinute?: number;
  /** For one client address. No limit when it is missing. */
  clientRequestsPerMinute?: number;
  /** Addresses or ranges, such as `10.0.0.0/8`, whose `X-Forwarded-For` is believed. */
  trustedProxies?: readonly string[];
  /** Requests that are being read or answered at one time. No limit when it is missing. */
  maxConcurrent?: number;
  /** How long a request may take to arrive. */
  requestTimeoutMs?: number;
  /** Gets one line of JSON for each request, without query text, headers or full addresses. */
  log?: (line: string) => void;
  now?: () => number;
}

export interface Entry {
  route: string;
  /** The MCP method and the tool, when the server knows them. */
  rpc?: string;
  tool?: string;
}

export interface Refusal {
  status: 429 | 503;
  message: string;
  retryAfter: string;
}

/** Node looks for late requests every 30 seconds unless told otherwise, which would make a limit of 10 seconds one of 40. */
export function timeouts(options: GateOptions): ServerOptions {
  const requestTimeout = options.requestTimeoutMs ?? 10_000;
  return { headersTimeout: Math.min(5_000, requestTimeout), requestTimeout, keepAliveTimeout: 5_000, connectionsCheckingInterval: Math.min(1_000, requestTimeout) };
}

/** Only a server with a public name may listen on more than loopback. */
export function checkListen(address: string, publicHost: string | undefined): void {
  if (LOOPBACK_ADDRESS.has(address)) return;
  if (isIP(address) === 0) throw new ScanError('invalid-input', 'The address to listen on must be an IP address or localhost.');
  if (publicHost === undefined) throw new ScanError('invalid-input', 'To listen on more than a loopback address, give the public host name too.');
}

export class Gate {
  readonly publicHost: string | undefined;
  closing = false;
  private readonly options: GateOptions;
  private readonly now: () => number;
  private readonly proxies = new BlockList();
  private windowStart: number;
  private used = 0;
  /** Requests in this minute by client. The limit for all clients bounds its size. */
  private readonly clients = new Map<string, number>();
  private active = 0;
  private ready: { until: number; answer: Promise<boolean> } | null = null;

  constructor(options: GateOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.windowStart = this.now();
    this.publicHost = options.publicHost?.toLowerCase();
    if (this.publicHost !== undefined && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(this.publicHost)) {
      throw new ScanError('invalid-input', 'The public host is a name such as mcp.example.com, without https:// or a path.');
    }
    if (options.clientRequestsPerMinute !== undefined && options.requestsPerMinute === undefined) {
      throw new ScanError('invalid-input', 'A limit for each client needs a limit for all clients.');
    }
    for (const proxy of options.trustedProxies ?? []) trust(this.proxies, proxy);
  }

  /** A website that points its own name at this machine still sends that name here. */
  knownHost(req: IncomingMessage): boolean {
    const host = (req.headers.host ?? '').toLowerCase();
    return (host !== '' && host === this.publicHost) || LOOPBACK_HOST.test(host);
  }

  /** Browsers send Origin with every POST. Only a page on the public name may call. */
  knownOrigin(req: IncomingMessage): boolean {
    const { origin } = req.headers;
    return origin === undefined || (this.publicHost !== undefined && origin.toLowerCase() === `https://${this.publicHost}`);
  }

  /** Follows one request until its connection is done with it. The caller may fill in more of the entry. */
  watch(req: IncomingMessage, res: ServerResponse, entry: Entry): Entry {
    const began = this.now();
    const client = this.options.log ? network(this.clientOf(req)) : '';
    this.active += 1;
    res.once('close', () => {
      this.active -= 1;
      this.options.log?.(JSON.stringify({ time: new Date(began).toISOString(), ...entry, status: res.headersSent ? res.statusCode : 0, complete: res.writableFinished, ms: this.now() - began, client }));
    });
    return entry;
  }

  /** Null when the request may go on. Call `watch` first. */
  refuse(req: IncomingMessage): Refusal | null {
    const { requestsPerMinute = Infinity, clientRequestsPerMinute, maxConcurrent = Infinity } = this.options;
    const now = this.now();
    if (now - this.windowStart >= MINUTE) {
      this.windowStart = now;
      this.used = 0;
      this.clients.clear();
    }
    const tooMany: Refusal = { status: 429, message: 'Too many requests.', retryAfter: String(Math.max(1, Math.ceil((this.windowStart + MINUTE - now) / 1000))) };
    if (this.active > maxConcurrent) return { status: 503, message: 'The server is busy.', retryAfter: '1' };
    if (this.used >= requestsPerMinute) return tooMany;
    if (clientRequestsPerMinute !== undefined) {
      const client = subscriber(this.clientOf(req));
      const count = this.clients.get(client) ?? 0;
      // A client over its own limit does not use up the limit for all.
      if (count >= clientRequestsPerMinute) return tooMany;
      this.clients.set(client, count + 1);
    }
    this.used += 1;
    return null;
  }

  /** Answers `/healthz` and `/readyz`, which say one word and nothing about the server. */
  async health(req: IncomingMessage, res: ServerResponse, check: () => Promise<unknown>): Promise<boolean> {
    const ready = req.url === '/readyz';
    if ((!ready && req.url !== '/healthz') || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
    const good = !ready || (!this.closing && (await this.isReady(check)));
    const status = good ? (ready ? 'ready' : 'ok') : 'unavailable';
    res.writeHead(good ? 200 : 503, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ status }));
    return true;
  }

  /** Opening a large or damaged catalog takes work, so callers share the answer for a second. */
  private isReady(check: () => Promise<unknown>): Promise<boolean> {
    if (!this.ready || this.now() >= this.ready.until) {
      this.ready = { until: this.now() + READY_FOR, answer: check().then(() => true, () => false) };
    }
    return this.ready.answer;
  }

  /** Takes no new connections, lets running requests end, and cuts what is left after `graceMs`. */
  close(server: Server, graceMs = 10_000): Promise<void> {
    this.closing = true;
    return new Promise((resolve) => {
      const timer = setTimeout(() => server.closeAllConnections(), graceMs);
      // A connection stays open for a while after its last answer, so look for idle ones until none is left.
      const sweep = setInterval(() => server.closeIdleConnections(), 50);
      server.close(() => {
        clearTimeout(timer);
        clearInterval(sweep);
        resolve();
      });
    });
  }

  /** The nearest address that is not a trusted proxy. What is further left in the header was written by the client. */
  private clientOf(req: IncomingMessage): string {
    let address = plain(req.socket.remoteAddress ?? '');
    const hops = String(req.headers['x-forwarded-for'] ?? '').split(',');
    while (hops.length > 0 && this.isProxy(address)) {
      const next = plain((hops.pop() as string).trim());
      if (isIP(next) === 0) break;
      address = next;
    }
    return address;
  }

  private isProxy(address: string): boolean {
    const family = isIP(address);
    return family !== 0 && this.proxies.check(address, family === 6 ? 'ipv6' : 'ipv4');
  }
}

function trust(list: BlockList, text: string): void {
  const [address, bits, ...rest] = text.split('/');
  const family = isIP(address);
  const most = family === 6 ? 128 : 32;
  if (family === 0 || rest.length > 0 || (bits !== undefined && (!/^\d{1,3}$/.test(bits) || Number(bits) < 1 || Number(bits) > most))) {
    throw new ScanError('invalid-input', 'A trusted proxy is an IP address or a range such as 10.0.0.0/8.');
  }
  list.addSubnet(address, bits === undefined ? most : Number(bits), family === 6 ? 'ipv6' : 'ipv4');
}

/** An IPv4 address that arrived over IPv6 is the same address. */
function plain(address: string): string {
  return /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1] ?? address;
}

/** One household or server usually gets a whole IPv6 /64. */
function subscriber(address: string): string {
  return isIP(address) === 6 ? prefix(address, 4) : address;
}

/** The part of an address that goes into the log. */
function network(address: string): string {
  const family = isIP(address);
  if (family === 6) return `${prefix(address, 3)}::/48`;
  return family === 4 ? `${address.split('.').slice(0, 3).join('.')}.0/24` : 'unknown';
}

function prefix(address: string, groups: number): string {
  const [head, tail] = address.split('%')[0].split('::');
  const left = head === '' ? [] : head.split(':');
  // Zeros stand between the two halves, so a short left half is filled up with them.
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const width = right.at(-1)?.includes('.') ? right.length + 1 : right.length;
  const all = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - width)).fill('0'), ...right];
  return all.slice(0, groups).map((group) => parseInt(group, 16).toString(16)).join(':');
}
