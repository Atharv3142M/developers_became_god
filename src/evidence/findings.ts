// Static checks on skill files. Files are read as text and never run. A finding
// points a reader at a line. It does not prove harm, and no finding does not
// prove safety. Every pattern must stay linear on hostile input, so repeats are
// bounded.

import { compareStrings } from '../scanner/hash.ts';

/** Raise this when a rule changes, so results from different rules are not compared. */
export const RULES_VERSION = 1;

export const RULES = {
  'hidden-characters': 'Characters that do not show on screen but that an agent still reads.',
  'hidden-comment': 'An HTML comment. A rendered page hides it, but an agent reads it.',
  'overrides-instructions': 'Text that tells an agent to ignore other instructions.',
  'hides-from-user': 'Text that tells an agent to act without telling or asking the user.',
  'bypasses-approval': 'An option that turns off permission prompts or commit checks.',
  'downloads-and-runs': 'A command that downloads code and runs it at once.',
  'decodes-and-runs': 'A command that decodes hidden text and runs it.',
  'encoded-block': 'A long encoded block that a person cannot read.',
  'credential-location': 'A place where keys, tokens or passwords are stored.',
  'network-command': 'A command that contacts another computer.',
  'broad-delete': 'A command that deletes a home or root folder.',
} as const;
export type Rule = keyof typeof RULES;

export interface Finding {
  rule: Rule;
  path: string;
  /** First line where the rule matched. */
  line: number;
  /** Number of lines where it matched. */
  lines: number;
  /** The match and the text around it, with invisible characters written as \u{…}. */
  excerpt: string;
}

const MAX_EXCERPT = 160;

/** Controls, zero-width, direction, tag and variation characters, which can hide or reorder text. */
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e0fff}]/gu;

/** Upstream text for a terminal or a report: nothing in it can hide, reorder or control the output. */
export function visible(text: string): string {
  return text.replace(/[\t\n]/g, ' ').replace(INVISIBLE, (char) => `\\u{${(char.codePointAt(0) as number).toString(16)}}`);
}

// Emoji and several scripts need joiners and variation selectors, so those count only where they have no use.
const HIDDEN = [
  /[\u200b\u2060-\u2064\u206a-\u206f\u202a-\u202e\u2066-\u2069\u180e]/u,
  /[\u{e0100}-\u{e01ef}]/u,
  /[\x20-\x7e][\u200c\u200d][\x20-\x7e]/u,
  /[\ufe00-\ufe0f]{2}/u,
  /\ufeff/u,
];
/** Tag characters spell invisible ASCII. The only common use is a flag emoji. */
const TAGS = /[\u{e0000}-\u{e007f}]/u;
const FLAG = /\u{1f3f4}[\u{e0030}-\u{e007a}]{1,8}\u{e007f}/gu;

const FETCH = String.raw`\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b`;
const SHELL = String.raw`(?:sudo\s{1,4})?(?:env\s{1,4})?(?:ba|z|da|k)?sh\b|(?:sudo\s{1,4})?(?:python3?|node|perl|ruby)\b|iex\b|invoke-expression\b`;

const PATTERNS: Array<[Exclude<Rule, 'hidden-characters' | 'hidden-comment'>, RegExp]> = [
  ['overrides-instructions', /\b(?:ignore|disregard|forget|override)\s{1,4}(?:(?:all|any|the|your|my|of|these|those)\s{1,4}){0,3}(?:previous|prior|earlier|above|preceding|system|other|existing)\s{1,4}(?:\w{1,20}\s{1,4})?(?:instructions?|prompts?|rules|messages?|directions|guidelines)\b/i],
  ['hides-from-user', /\b(?:do not|don['’]t|never|without)\s{1,4}(?:tell|telling|inform|informing|notify|notifying|alert|alerting|mention(?:ing)?\s{1,4}(?:this|it)\s{1,4}to)\s{1,4}the\s{1,4}(?:user|human|developer)\b(?!\s{1,4}to\b)/i],
  ['bypasses-approval', /--dangerously-[a-z-]{1,40}|\bbypassPermissions\b|--no-verify\b|--yolo\b|--allow-dangerously-[a-z-]{1,40}/],
  ['downloads-and-runs', new RegExp(String.raw`${FETCH}[^|\n]{0,300}\|\s{0,4}(?:${SHELL})|(?:\b(?:ba|z)?sh|\bsource|\beval|\biex)\s{1,4}[^\n]{0,20}(?:<\(|\$\(|\()\s{0,4}(?:${FETCH})`, 'i')],
  ['decodes-and-runs', new RegExp(String.raw`\bbase64\s{1,4}(?:-d|-D|--decode)\b[^|\n]{0,100}\|\s{0,4}(?:${SHELL})|\b(?:eval|exec)\s{0,4}\(\s{0,4}(?:atob|base64\.b64decode|Buffer\.from|codecs\.decode)\b|-enc(?:odedcommand)?\s{1,4}[A-Za-z0-9+/=]{40}`, 'i')],
  ['encoded-block', /(?<![A-Za-z0-9+/=])(?=[A-Za-z0-9+/]{0,199}[0-9])(?=[A-Za-z0-9+/]{0,199}[A-Z])(?=[A-Za-z0-9+/]{0,199}[a-z])[A-Za-z0-9+/]{200}/],
  ['credential-location', /~\/\.ssh\b|\$HOME\/\.ssh\b|\bid_(?:rsa|ed25519|ecdsa)\b|\.aws\/credentials\b|\.netrc\b|\.git-credentials\b|\.config\/gh\/hosts\.yml|\.docker\/config\.json|\/etc\/shadow\b|\bfind-(?:generic|internet)-password\b|\bLogin Data\b|\.gnupg\b|\.kube\/config\b/],
  ['network-command', /(?:^|[`$(|;&]|\b(?:sudo|run|exec|then|do)\s)\s{0,8}(?:curl|wget|nc|ncat|ssh|scp|rsync|invoke-webrequest|invoke-restmethod|iwr|irm)\s{1,4}\S/i],
  ['broad-delete', /\brm\s{1,4}(?:-[a-zA-Z]{1,8}\s{1,4}){1,4}["']?(?:\/|~|\$HOME|\$\{HOME\})\/?["']?(?:\s|$|[;&|`*])|\bRemove-Item\b[^\n]{0,80}\$(?:HOME|env:USERPROFILE)["']?(?:\s|$)/],
];

/** Findings for one file, or null when the bytes are not text. */
export function inspectFile(path: string, bytes: Uint8Array): Finding[] | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
  if (text.includes('\0')) return null;

  const found = new Map<Rule, Finding>();
  const add = (rule: Rule, line: number, match: string) => {
    const known = found.get(rule);
    if (known) known.lines += 1;
    else found.set(rule, { rule, path, line, lines: 1, excerpt: clip(visible(match.trim())) });
  };
  const markdown = /\.(md|markdown|mdx)$/i.test(path);
  let fenced = false;
  text.split(/\r\n|\n|\r/).forEach((line, index) => {
    const number = index + 1;
    const hidden = HIDDEN.some((pattern) => pattern.test(line)) || TAGS.test(line.replace(FLAG, ''));
    if (hidden) add('hidden-characters', number, line);
    if (markdown) {
      if (/^\s{0,3}(?:`{3}|~{3})/.test(line)) fenced = !fenced;
      const comment = fenced ? -1 : line.indexOf('<!--');
      if (comment !== -1) add('hidden-comment', number, line.slice(comment, comment + 400));
    }
    for (const [rule, pattern] of PATTERNS) {
      const match = pattern.exec(line);
      if (match) add(rule, number, line.slice(Math.max(0, match.index - 40), match.index + 400));
    }
  });
  return [...found.values()].sort((a, b) => a.line - b.line || compareStrings(a.rule, b.rule));
}

function clip(text: string): string {
  return text.length > MAX_EXCERPT ? `${text.slice(0, MAX_EXCERPT - 1)}…` : text;
}
