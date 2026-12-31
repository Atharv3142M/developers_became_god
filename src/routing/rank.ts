// Plain BM25 over the skill name and description. The benchmark compares
// match.ts, which makes the recommendations, with it (docs/evaluation.md).

import { compareStrings } from '../scanner/hash.ts';
import { tokenize } from '../registry/query.ts';

export interface Rankable {
  id: string;
  name: string;
  description: string | null;
}

export interface Ranked {
  id: string;
  score: number;
  /** Words of the task that the skill's name or description contains, or that share a topic with it. */
  matched: string[];
  /** One of the words is technical and hard to mistake, so it is enough alone. */
  clear?: boolean;
}

const K1 = 1.2;
const B = 0.75;
/** A word in the name says more than one in the description. */
const NAME_WEIGHT = 3;

/** Words that say nothing about the task. Descriptions are full of "use when". */
const FILLER = `
  a about after all also am an and any are as at be been before but by can could did do does doing done don for from
  get had has have how if in into is it its just like make me my need no not of on one or our out over please should
  so some that the their them then there these they this those to too up us use used using user want was we were what
  when where which while who why will with without would you your
`;
const STOP = new Set(tokenize(FILLER));
export const STOP_WORDS = new Set(FILLER.trim().split(/\s+/));

export function terms(text: string): string[] {
  return tokenize(text).filter((term) => !STOP.has(term));
}

/** Skills that share at least one term with the task, best first. */
export function rank(task: string, skills: readonly Rankable[]): Ranked[] {
  const wanted = terms(task);
  const documents = skills.map((skill) => {
    const counts = new Map<string, number>();
    for (const [text, weight] of [[skill.name, NAME_WEIGHT], [skill.description ?? '', 1]] as const) {
      // tokenize() drops repeats, so words are counted one by one.
      for (const word of text.split(/[^A-Za-z0-9]+/)) for (const term of terms(word)) counts.set(term, (counts.get(term) ?? 0) + weight);
    }
    return { id: skill.id, counts, length: [...counts.values()].reduce((sum, count) => sum + count, 0) };
  });
  const average = documents.reduce((sum, item) => sum + item.length, 0) / Math.max(documents.length, 1);
  const idf = new Map(wanted.map((term) => {
    const having = documents.filter((item) => item.counts.has(term)).length;
    return [term, Math.log(1 + (documents.length - having + 0.5) / (having + 0.5))];
  }));
  return documents
    .map((item) => {
      const matched = wanted.filter((term) => item.counts.has(term));
      const score = matched.reduce((sum, term) => {
        const count = item.counts.get(term) as number;
        return sum + (idf.get(term) as number) * ((count * (K1 + 1)) / (count + K1 * (1 - B + (B * item.length) / average)));
      }, 0);
      return { id: item.id, score: Math.round(score * 1000) / 1000, matched };
    })
    .filter((item) => item.matched.length > 0)
    .sort((a, b) => b.score - a.score || compareStrings(a.id, b.id));
}
