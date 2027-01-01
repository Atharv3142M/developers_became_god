// What the published catalog may say about a skill. Some of these sentences quote
// text that the skill wrote (a link target, a name, a path). Only the fixed sentences
// below, and the templates with short plain values, are published. Everything else
// becomes GENERAL_SENTENCE. The limits live here, so that the validator and the site can match them.

export const PUBLIC_TEXT_LIMITS = {
  /** A link target, name or path that a skill wrote. */
  value: 200,
  /** A whole sentence. */
  sentence: 500,
} as const;

/** A plain value: one token of letters, digits and . _ @ + / -, with no spaces, starting with a letter or digit. */
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._@+/-]*$/;
const WORDS = /^[a-z][a-z-]{0,39}$/;

export const GENERAL_SENTENCE = 'A point about this skill is not shown here. See the scan report for details.';
export const GENERAL_TARGET = 'a reference that is not shown';

const FIXED = new Set([
  'The publisher removed this skill. This is its last version that DBG saw.',
  'DBG could not read all of the source at this commit, so something may be missing.',
  'This version is not the current one of its source.',
  'A reviewer rejected this version.',
  'A security check has a finding that stops an install.',
  'No skill with that name exists at this commit.',
  'The tree was partial, so the target could not be checked.',
  'The target exists at this commit.',
  'The scanner saw this mention, but no reviewed recipe says whether it is required.',
  'The closure is incomplete until it is.',
]);

/** A plain value a skill may have put in a sentence, or null when it is not plain. */
export function plainValue(value: string): string | null {
  return value.length <= PUBLIC_TEXT_LIMITS.value && PLAIN.test(value) ? value : null;
}

/** A link target, name or path, or GENERAL_TARGET when it is not plain. */
export function publicTarget(value: string): string {
  return plainValue(value) ?? GENERAL_TARGET;
}

const TEMPLATES: RegExp[] = [
  /^It needs the skill "([^"]+)", which this catalog leaves out\.$/,
  /^Link target (.+) does not exist at this commit\.$/,
  /^Link target (.+) leaves the repository\.$/,
  /^Shared file link (.+) leaves the repository\.$/,
  /^A linked file could not be verified \((.+)\)\. The closure is incomplete until it is\.$/,
  /^Mentions "([^"]+)" at (.+) line (\d{1,7})\. (No skill with that name exists at this commit\.|The tree was partial, so the target could not be checked\.|The target exists at this commit\.) A reviewed recipe declares this ([a-z-]{1,40}) edge but it is ([a-z-]{1,40})\.$/,
  /^Mentions "([^"]+)" at (.+) line (\d{1,7})\. (No skill with that name exists at this commit\.|The tree was partial, so the target could not be checked\.|The target exists at this commit\.) The scanner saw this mention, but no reviewed recipe says whether it is required\.$/,
  /^There are \d{1,4} more open points\.$/,
];

/** A sentence from the catalog, kept only when it is fixed or a template with plain values. */
export function publicSentence(text: string): string {
  if (text.length > PUBLIC_TEXT_LIMITS.sentence) return GENERAL_SENTENCE;
  if (FIXED.has(text)) return text;
  for (const template of TEMPLATES) {
    const match = template.exec(text);
    if (!match) continue;
    const values = match.slice(1);
    const plain = values.every((value) => {
      if (value === undefined) return true;
      if (/^\d+$/.test(value)) return true;
      if (/^(No skill|The tree|The target|The scanner|A reviewed)/.test(value)) return true;
      if (/^[a-z-]+$/.test(value) && (WORDS.test(value) || value === 'dependency')) return true;
      return plainValue(value) !== null;
    });
    if (plain) return text;
  }
  return GENERAL_SENTENCE;
}
