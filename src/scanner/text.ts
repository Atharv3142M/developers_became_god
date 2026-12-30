// Inert text analysis: upstream Markdown is parsed as data and never rendered
// or executed.

import type { Evidence } from './types.ts';

const MAX_EXCERPT = 160;
const MAX_FRONTMATTER_LINES = 200;

export interface Frontmatter {
  name: string | null;
  description: string | null;
  error: string | null;
}

/** Reads the top-level scalar `name` and `description` keys from frontmatter. */
export function parseFrontmatter(text: string): Frontmatter {
  const { values, error } = frontmatterScalars(text);
  const name = values.get('name')?.value || null;
  return { name, description: values.get('description')?.value || null, error: error ?? (name ? null : 'frontmatter has no name') };
}

/**
 * Reads top-level scalar keys, with their line numbers, from a YAML
 * frontmatter block. Anything more complex is ignored rather than evaluated.
 */
export function frontmatterScalars(text: string): { values: Map<string, { value: string; line: number }>; error: string | null } {
  const values = new Map<string, { value: string; line: number }>();
  const lines = splitLines(text);
  if (lines[0]?.trim() !== '---') return { values, error: 'missing frontmatter' };
  let end = -1;
  for (let i = 1; i < Math.min(lines.length, MAX_FRONTMATTER_LINES); i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return { values, error: 'unterminated frontmatter' };

  for (let i = 1; i < end; i += 1) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    const [, key, rawValue] = match;
    const line = i + 1;
    let value = rawValue.trim();
    if (/^[>|][-+]?$/.test(value)) {
      const folded = value.startsWith('>');
      const block: string[] = [];
      while (i + 1 < end && (/^\s/.test(lines[i + 1]) || lines[i + 1] === '')) {
        i += 1;
        block.push(lines[i].trim());
      }
      value = block.join(folded ? ' ' : '\n').trim();
    } else {
      value = unquote(value);
    }
    if (!values.has(key)) values.set(key, { value, line });
  }
  return { values, error: null };
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && first === last) {
      const inner = value.slice(1, -1);
      return first === "'" ? inner.replace(/''/g, "'") : inner.replace(/\\"/g, '"');
    }
  }
  return value;
}

export function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

export function excerpt(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > MAX_EXCERPT ? `${trimmed.slice(0, MAX_EXCERPT - 1)}…` : trimmed;
}

export interface RawReference {
  kind: 'link' | 'path-mention';
  raw: string;
  line: number;
}

// Upstream text can be hostile, so links are matched in steps that each read a
// character once. One regular expression for all of it takes minutes on "[[[[…".
const LINK_OPEN = /\[[^[\]\n]*\]\(\s*/g;
const LINK_TARGET_END = /[)\s>]/g;
const LINK_CLOSE = />?(?:\s+["'][^"']*["'])?\s*\)/y;
const BACKTICK_PATH = /`([A-Za-z0-9_./-]+\.(?:md|markdown|txt|json|ya?ml|toml|sh|ps1|cmd|js|cjs|mjs|ts|py|rb|dot|html|css|svg|png|jpg))`/g;

/** Targets of `[text](target)`, `[text](<target>)` and `[text](target "title")` in one line. */
export function linkTargets(line: string): string[] {
  const found: string[] = [];
  let end = -1; // end of the current target
  let close = -1; // where the link that has this target ends, or -1
  LINK_OPEN.lastIndex = 0;
  while (LINK_OPEN.exec(line) !== null) {
    let start = LINK_OPEN.lastIndex;
    if (line[start] === '<' && start + 1 < line.length && !/[)\s>]/.test(line[start + 1])) start += 1;
    if (start >= end) {
      LINK_TARGET_END.lastIndex = start;
      const stop = LINK_TARGET_END.exec(line);
      if (stop === null) break; // nothing closes this link or a later one
      end = stop.index;
      LINK_CLOSE.lastIndex = end;
      close = LINK_CLOSE.test(line) ? LINK_CLOSE.lastIndex : -1;
    }
    if (close === -1 || start === end) continue;
    found.push(line.slice(start, end));
    LINK_OPEN.lastIndex = close;
  }
  return found;
}

/**
 * Relative file references: Markdown links and backticked file paths.
 * Fenced code blocks are skipped because they usually hold example Markdown.
 */
export function findFileReferences(text: string): RawReference[] {
  const found: RawReference[] = [];
  const lines = splitLines(text);
  let fence: string | null = null;
  lines.forEach((line, index) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (fence === null || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence === null ? marker : null;
      return;
    }
    if (fence !== null) return;
    for (const raw of linkTargets(line)) found.push({ kind: 'link', raw, line: index + 1 });
    for (const match of line.matchAll(BACKTICK_PATH)) {
      found.push({ kind: 'path-mention', raw: match[1], line: index + 1 });
    }
  });
  return found;
}

/** Strips anchors and queries and decodes a link target. Null for external targets. */
export function normalizeLinkTarget(raw: string): string | null {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)) return null;
  if (raw.startsWith('#')) return null;
  const withoutAnchor = raw.split('#')[0].split('?')[0];
  if (withoutAnchor === '') return null;
  try {
    return decodeURIComponent(withoutAnchor);
  } catch {
    return withoutAnchor;
  }
}

export interface SkillMention {
  name: string;
  namespace: string | null;
  evidence: Evidence;
}

/**
 * Finds mentions of sibling skills by name. Matches `namespace:name`,
 * backticked names and bare hyphenated names. Each match is an observation,
 * not a dependency decision.
 */
export function findSkillMentions(
  text: string,
  path: string,
  candidates: Set<string>,
  namespaces: Set<string>,
): SkillMention[] {
  const found: SkillMention[] = [];
  const lines = splitLines(text);
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    const add = (name: string, namespace: string | null) => {
      const key = `${index}:${name}`;
      if (seen.has(key) || !candidates.has(name)) return;
      seen.add(key);
      found.push({ name, namespace, evidence: { path, line: index + 1, excerpt: excerpt(line) } });
    };
    for (const match of line.matchAll(/(?<![\w/.-])([a-z0-9][a-z0-9-]*):([a-z0-9][a-z0-9-]*)(?![\w-])/g)) {
      if (namespaces.has(match[1])) add(match[2], match[1]);
    }
    for (const match of line.matchAll(/`([a-z0-9][a-z0-9-]*)`/g)) add(match[1], null);
    for (const match of line.matchAll(/(?<![\w/.:`-])([a-z0-9]+(?:-[a-z0-9]+)+)(?![\w/.`-])/g)) add(match[1], null);
  });
  return found;
}

const CAPABILITY_PATTERNS: Array<{ capability: string; pattern: RegExp }> = [
  { capability: 'subagents', pattern: /\bsub-?agents?\b/i },
  { capability: 'mcp', pattern: /\bMCP server\b/ },
];

export function findCapabilityHints(text: string, path: string): Array<{ capability: string; evidence: Evidence }> {
  const found: Array<{ capability: string; evidence: Evidence }> = [];
  const lines = splitLines(text);
  for (const { capability, pattern } of CAPABILITY_PATTERNS) {
    const index = lines.findIndex((line) => pattern.test(line));
    if (index !== -1) found.push({ capability, evidence: { path, line: index + 1, excerpt: excerpt(lines[index]) } });
  }
  return found;
}
