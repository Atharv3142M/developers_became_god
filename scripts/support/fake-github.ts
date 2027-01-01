// A local stand-in for GitHub with synthetic repositories, for the offline checks in
// scripts/. It serves the API and raw file addresses the CLI calls, and it can be told
// to answer with a fault. No other address is contacted.

import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FixtureProvider, textBytes } from '../../src/providers/fixture.ts';
import { ScanError } from '../../src/scanner/errors.ts';

export const REPO = 'fixture/pack';
export const OTHER = 'fixture/other';

export const skill = (name: string, body: string) =>
  textBytes(`---\nname: ${name}\ndescription: ${name} for the package test.\nlicense: MIT\n---\n\n${body}\n`);

export type Fault = 'none' | 'tampered' | 'elsewhere' | 'rate-limited' | 'garbage';

export interface FakeGitHub {
  /** Base address of the server. Pass it to the CLI as SMOKE_SERVER. */
  readonly url: string;
  readonly pack: FixtureProvider;
  readonly other: FixtureProvider;
  /** Commit of REPO on version one and version two. */
  readonly v1: string;
  readonly v2: string;
  /** Change how the server answers. Reset it to 'none' between checks. */
  readonly state: { fault: Fault; origins: Set<string> };
  /** The first unexpected error in the server, if any. */
  serverProblem(): unknown;
  close(): void;
}

/** Starts the server. Requests must carry the token, except the raw file addresses. */
export async function startFakeGitHub(token: string): Promise<FakeGitHub> {
  const files = new Map([
    [
      'skills/debug/SKILL.md',
      skill('debug', 'Find the cause first. Then use `verify`.\n\nRead [the guide](guide.md).'),
    ],
    ['skills/debug/guide.md', textBytes('Version one.\n')],
    ['skills/debug/old.md', textBytes('Only in version one.\n')],
    ['skills/verify/SKILL.md', skill('verify', 'Run the check again.')],
  ]);
  const pack = new FixtureProvider({ id: 9101, fullName: REPO });
  const v1 = pack.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' });
  const changed = new Map([
    ...files,
    ['skills/debug/guide.md', textBytes('Version two.\n')],
    ['skills/debug/new.md', textBytes('Only in version two.\n')],
  ]);
  changed.delete('skills/debug/old.md');
  const v2 = pack.addCommit({ files: changed, committedAt: '2026-12-02T00:00:00Z', parents: [v1] });
  pack.setBranch('main', v1);
  const other = new FixtureProvider({ id: 9102, fullName: OTHER });
  other.setTag(
    'v1',
    other.addCommit({
      files: new Map([['skills/verify/SKILL.md', skill('verify', 'Another skill with a taken name.')]]),
      committedAt: '2026-12-01T00:00:00Z',
    }),
  );

  const state: { fault: Fault; origins: Set<string> } = { fault: 'none', origins: new Set<string>() };

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = String(request.headers['x-smoke-origin']);
    state.origins.add(origin);
    const api = origin === 'https://api.github.com';
    assert.equal(request.headers.authorization, api ? `Bearer ${token}` : undefined, `token sent to ${origin}`);
    const send = (value: unknown) => response.end(JSON.stringify(value));
    if (state.fault === 'elsewhere')
      return void response.writeHead(302, { location: 'https://example.invalid/' }).end();
    if (state.fault === 'rate-limited') return void response.writeHead(429, { 'retry-after': '60' }).end(token);
    if (state.fault === 'garbage') return void response.end('<html>');

    const parts = decodeURIComponent(new URL(request.url ?? '', 'http://localhost').pathname)
      .split('/')
      .slice(1);
    if (api) parts.shift(); // "repos"
    const [owner, name, ...rest] = parts;
    const repo = { owner, name };
    const provider = `${owner}/${name}` === OTHER ? other : pack;
    if (!api) {
      const [commit, ...path] = rest;
      const bytes = await provider.readBlob(repo, commit, {
        path: path.join('/'),
        mode: '100644',
        type: 'blob',
        sha: '',
        size: null,
      });
      return void response.end(state.fault === 'tampered' ? Buffer.from(bytes).fill(0x21) : bytes);
    }
    const info = await provider.getRepository(repo);
    if (rest.length === 0)
      return void send({ id: info.id, full_name: info.fullName, default_branch: 'main', private: false });
    const [, kind, ...tail] = rest;
    if (kind === 'ref') {
      const ref = `refs/${tail.join('/')}`;
      return void send({ ref, object: { type: 'commit', sha: (await provider.resolveRef(repo, ref)).commitSha } });
    }
    // The scanner asks for a tree by its own id, so look for the commit that has it.
    for (const sha of kind === 'commits' ? tail : provider === pack ? [v1, v2] : ['refs/tags/v1']) {
      const commit = await provider.resolveRef(repo, sha);
      if (kind === 'commits')
        return void send({
          sha: commit.commitSha,
          tree: { sha: commit.treeSha },
          committer: { date: commit.committedAt },
        });
      if (commit.treeSha !== tail[0]) continue;
      const tree = await provider.getTree(repo, commit);
      return void send({ sha: tree.treeSha, tree: tree.entries, truncated: false });
    }
    throw new ScanError('not-found', 'No such address.');
  }

  let problem: unknown = null;
  const server: Server = createServer((request, response) => {
    answer(request, response).catch((error: unknown) => {
      if (!(error instanceof ScanError)) problem ??= error;
      response.writeHead(404).end('{}');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    pack,
    other,
    v1,
    v2,
    state,
    serverProblem: () => problem,
    close: () => server.close(),
  };
}
