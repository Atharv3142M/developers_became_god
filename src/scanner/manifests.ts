// Plugin, marketplace and hook manifests are parsed as JSON data. Declared
// commands are recorded as strings and never run.

import { basename, dirname, joinPath, resolveRelative } from './paths.ts';

export interface ManifestCandidate {
  path: string;
  format: string;
  host: string | null;
  /** Directory the manifest describes (the pack or marketplace root). */
  root: string;
  kind: 'plugin' | 'marketplace' | 'portable-candidate';
}

const HOST_ALIASES: Record<string, string> = { claude: 'claude-code', codex: 'codex', cursor: 'cursor' };

export function classifyManifestPath(path: string): ManifestCandidate | null {
  const name = basename(path);
  const dir = dirname(path);
  const dirName = basename(dir);
  const hostDir = /^\.([a-z0-9-]+)-plugin$/.exec(dirName);
  if (hostDir && (name === 'plugin.json' || name === 'plugin.yaml' || name === 'plugin.yml')) {
    const host = HOST_ALIASES[hostDir[1]] ?? hostDir[1];
    return { path, format: `${hostDir[1]}-plugin`, host, root: dirname(dir), kind: 'plugin' };
  }
  if (hostDir && name === 'marketplace.json') {
    return { path, format: `${hostDir[1]}-marketplace`, host: HOST_ALIASES[hostDir[1]] ?? hostDir[1], root: dirname(dir), kind: 'marketplace' };
  }
  if (path === '.agents/plugins/marketplace.json' || path.endsWith('/.agents/plugins/marketplace.json')) {
    return { path, format: 'codex-marketplace', host: 'codex', root: dirname(dirname(dir)), kind: 'marketplace' };
  }
  if (name === 'gemini-extension.json') {
    return { path, format: 'gemini-extension', host: 'gemini-cli', root: dir, kind: 'plugin' };
  }
  if (name === 'plugin.json') {
    return { path, format: 'agent-plugin', host: null, root: dir, kind: 'portable-candidate' };
  }
  return null;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function isPortableManifest(data: unknown): boolean {
  return isRecord(data) && typeof data.$schema === 'string' && data.$schema.includes('agent-plugins.org');
}

const COMPONENT_KEYS = ['skills', 'commands', 'agents', 'hooks', 'mcpServers', 'lspServers', 'apps', 'outputStyles'];

export interface ParsedManifest {
  name: string | null;
  version: string | null;
  declares: Record<string, { kind: string; paths: string[] }>;
  plugins: Array<{ name: string | null; source: string | null; resolvedPath: string | null }>;
  inlineHooks: unknown;
}

export function readManifest(candidate: ManifestCandidate, data: unknown): ParsedManifest {
  const result: ParsedManifest = { name: null, version: null, declares: {}, plugins: [], inlineHooks: null };
  if (!isRecord(data)) return result;
  result.name = stringOrNull(data.name);
  result.version = stringOrNull(data.version);
  for (const key of COMPONENT_KEYS) {
    if (!(key in data)) continue;
    const value = data[key];
    const paths: string[] = [];
    const collect = (item: unknown) => {
      if (typeof item === 'string') {
        const resolved = resolveRelative(candidate.root, item);
        paths.push(resolved ?? item);
      }
    };
    if (Array.isArray(value)) value.forEach(collect);
    else collect(value);
    const kind = Array.isArray(value) ? 'array' : isRecord(value) ? (Object.keys(value).length === 0 ? 'empty' : 'inline') : typeof value;
    result.declares[key] = { kind, paths: paths.sort() };
    if (key === 'hooks' && isRecord(value) && Object.keys(value).length > 0) result.inlineHooks = value;
  }
  if (candidate.kind === 'marketplace' && Array.isArray(data.plugins)) {
    for (const plugin of data.plugins) {
      if (!isRecord(plugin)) continue;
      const source = plugin.source;
      let sourcePath: string | null = null;
      if (typeof source === 'string') sourcePath = source;
      else if (isRecord(source) && source.source === 'local' && typeof source.path === 'string') sourcePath = source.path;
      const local = sourcePath !== null && !/^[a-z][a-z0-9+.-]*:/i.test(sourcePath);
      result.plugins.push({
        name: stringOrNull(plugin.name),
        source: sourcePath,
        resolvedPath: local && sourcePath !== null ? resolveRelative(candidate.root, sourcePath) : null,
      });
    }
  }
  return result;
}

export interface ParsedHooks {
  parsed: boolean;
  events: string[];
  commands: string[];
}

const MAX_COMMAND_LENGTH = 200;

/** Lists hook events and command strings. Commands are data only. */
export function readHooks(data: unknown): ParsedHooks {
  const root = isRecord(data) && isRecord(data.hooks) ? data.hooks : isRecord(data) ? data : null;
  if (!root) return { parsed: false, events: [], commands: [] };
  const commands = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 6) return;
    if (Array.isArray(value)) value.forEach((item) => visit(item, depth + 1));
    else if (isRecord(value)) {
      if (typeof value.command === 'string') {
        commands.add(value.command.length > MAX_COMMAND_LENGTH ? `${value.command.slice(0, MAX_COMMAND_LENGTH - 1)}…` : value.command);
      }
      for (const nested of Object.values(value)) visit(nested, depth + 1);
    }
  };
  const nested = isRecord(data) && isRecord(data.hooks);
  const events = Object.keys(root).filter((key) => (nested ? /^[A-Za-z][A-Za-z0-9]*$/ : /^[A-Z][A-Za-z]+$/).test(key));
  for (const event of events) visit(root[event], 0);
  return { parsed: true, events: events.sort(), commands: [...commands].sort() };
}

export function conventionalHookPaths(root: string, allPaths: Iterable<string>): string[] {
  const hooksDir = joinPath(root, 'hooks');
  const found: string[] = [];
  for (const path of allPaths) {
    if (dirname(path) === hooksDir && /^hooks.*\.json$/.test(basename(path))) found.push(path);
  }
  return found.sort();
}
