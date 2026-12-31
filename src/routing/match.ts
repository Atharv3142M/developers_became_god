// Ranks skills for a task: BM25 with the name and the description as separate
// fields, plus a small list of related words. No model and no network, and the
// same input gives the same order.

import { compareStrings } from '../scanner/hash.ts';
import { STOP_WORDS, type Rankable, type Ranked } from './rank.ts';
import { EVERYDAY, TECHNICAL, TOPICS } from './vocabulary.ts';

const K1 = 1.2;
const B = 0.5;
/** What a related word is worth, compared with the word itself. */
const RELATED = 0.6;
/** What a word in the name is worth, compared with a single one in the description. */
const NAME_WEIGHT = 1.5;
/** What an everyday word is worth, and what is left of a score that rests on fewer than two other words. */
const EVERYDAY_WEIGHT = 0.5;
const THIN = 0.5;

/** Cuts common endings, so "migrating", "migrate" and "migration" are one word. */
export function stem(word: string): string {
  let text = word;
  if (text.length > 4 && text.endsWith('ies')) text = `${text.slice(0, -3)}y`;
  else if (text.length > 3 && /[^siu]s$/.test(text)) text = text.slice(0, -1);
  for (const ending of ['ing', 'ed', 'ion']) {
    if (text.length - ending.length < 3 || !text.endsWith(ending)) continue;
    text = text.slice(0, -ending.length).replace(/([bdgmnprt])\1$/, '$1');
    break;
  }
  return text.length > 3 ? text.replace(/e$/, '') : text;
}

/** The words of a text in order. */
function words(text: string): string[] {
  return text.toLowerCase().replace(/\b(next|vue|node|express)\.js\b/g, '$1js').split(/[^a-z0-9]+/).filter((word) => word.length > 1);
}

/** Stemmed word or two-word phrase → its topics. */
const PHRASES = new Map<string, Set<string>>();
for (const [topic, entries] of Object.entries(TOPICS)) {
  for (const entry of entries) {
    const key = entry.split(' ').map(stem).join(' ');
    PHRASES.set(key, (PHRASES.get(key) ?? new Set()).add(topic));
  }
}

const technical = new Set(TECHNICAL.trim().split(/\s+/).map(stem));
const everyday = new Set(EVERYDAY.trim().split(/\s+/).map(stem));

interface Token {
  word: string;
  stem: string;
  topics: Set<string>;
}

/** Words that say something. A known phrase is read as one word. */
function read(text: string): Token[] {
  const all = words(text);
  const tokens: Token[] = [];
  for (let index = 0; index < all.length; index += 1) {
    const one = stem(all[index]);
    const two = index + 1 < all.length ? `${one} ${stem(all[index + 1])}` : '';
    if (PHRASES.has(two)) {
      tokens.push({ word: `${all[index]} ${all[index + 1]}`, stem: two, topics: PHRASES.get(two) as Set<string> });
      index += 1;
    } else if (!STOP_WORDS.has(all[index])) {
      tokens.push({ word: all[index], stem: one, topics: PHRASES.get(one) ?? new Set() });
    }
  }
  return tokens;
}

/** Counts of words, and of topics as `#topic`. */
function count(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of read(text)) {
    for (const key of [token.stem, ...[...token.topics].map((topic) => `#${topic}`)]) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

const lengthOf = (counts: Map<string, number>) => [...counts].reduce((sum, [key, value]) => sum + (key.startsWith('#') ? 0 : value), 0);

/** Skills that share a word or a topic with the task, best first. */
export function rankByFields(task: string, skills: readonly Rankable[]): Ranked[] {
  const wanted = [...new Map(read(task).map((token) => [token.stem, token])).values()];
  const documents = skills.map((skill) => {
    const name = count(skill.name);
    const description = count(skill.description ?? '');
    return { id: skill.id, name, description, length: lengthOf(description) };
  });
  const average = Math.max(documents.reduce((sum, item) => sum + item.length, 0) / Math.max(documents.length, 1), 1);
  const inNames = new Map<string, number>();
  const inTexts = new Map<string, number>();
  for (const item of documents) {
    for (const key of item.name.keys()) inNames.set(key, (inNames.get(key) ?? 0) + 1);
    for (const key of item.description.keys()) inTexts.set(key, (inTexts.get(key) ?? 0) + 1);
  }
  const rarity = (number: number) => Math.log(1 + (documents.length - number + 0.5) / (number + 0.5));
  const value = (key: string, item: (typeof documents)[number]): number => {
    const text = (item.description.get(key) ?? 0) / (1 - B + (B * item.length) / average);
    const fromName = item.name.has(key) ? NAME_WEIGHT * rarity(inNames.get(key) as number) : 0;
    return fromName + (text > 0 ? rarity(inTexts.get(key) as number) * ((text * (K1 + 1)) / (text + K1)) : 0);
  };
  return documents
    .map((item) => {
      const hits = new Map<string, { word: string; score: number; plain: boolean }>();
      for (const token of wanted) {
        const exact = value(token.stem, item) * (everyday.has(token.stem) ? EVERYDAY_WEIGHT : 1);
        let best = { key: token.stem, score: exact };
        for (const topic of token.topics) {
          const score = RELATED * value(`#${topic}`, item);
          if (score > best.score) best = { key: `#${topic}`, score };
        }
        // Two words of one topic are one piece of evidence.
        if (best.score > (hits.get(best.key)?.score ?? 0)) hits.set(best.key, { word: token.word, score: best.score, plain: everyday.has(token.stem) });
      }
      // A phrase or a technical word says as much as two other words.
      const solid = [...hits.values()].reduce((sum, hit) => sum + (hit.plain ? 0 : hit.word.includes(' ') || technical.has(stem(hit.word)) ? 2 : 1), 0);
      const score = [...hits.values()].reduce((sum, hit) => sum + hit.score, 0) * (solid < 2 ? THIN : 1);
      const matched = new Set([...hits.values()].map((hit) => hit.word));
      return { id: item.id, score: Math.round(score * 1000) / 1000, matched: wanted.map((token) => token.word).filter((word) => matched.has(word)), clear: [...matched].some((word) => technical.has(stem(word))) };
    })
    .filter((item) => item.matched.length > 0)
    .sort((a, b) => b.score - a.score || compareStrings(a.id, b.id));
}
