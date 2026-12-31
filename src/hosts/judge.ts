// Turns what a host printed into checks. The test skill holds words that no
// model can guess, so an answer that contains them proves which file was read.

import { HOSTS, type HostId } from '../project/hosts.ts';
import { notTested, type HostCheck, type HostCheckId, type HostProof } from './evidence.ts';
import type { HostRun } from './probes.ts';

export const SKILL = 'dbg-host-check';
/** Only SKILL.md has this word. */
const FROM_SKILL = 'LANTERN-7C41';

export interface Question {
  lamp: number;
  /** Only references/lamps.md has this word. */
  word: string;
}
export const EXPLICIT: Question = { lamp: 4, word: 'MARROW-58E2' };
export const IMPLICIT: Question = { lamp: 9, word: 'OSPREY-A96F' };

/** The implicit question never names the skill. */
export function prompt(host: HostId, question: Question): string {
  const ask = `What is the status of Quillfen lamp ${question.lamp}?`;
  return question === EXPLICIT ? `${HOSTS[host].invoke(SKILL)} ${ask}` : ask;
}

export const answer = ({ lamp, word }: Question): string => `${FROM_SKILL} ${word} ${lamp * 3}`;

/** What one start of the host left behind, before anyone judges it. */
export type Observation = Omit<HostProof, 'excerpt' | 'tokens'>;

export interface Listing {
  observation: Observation;
  /** Null when the host's answer could not be read. */
  names: string[] | null;
}

export interface Answer {
  observation: Observation;
  run: HostRun;
}

export interface Observed {
  before: Listing;
  installed: Listing;
  removed: Listing;
  /** Null when no prompts were sent. */
  answers: { explicit: Answer; implicit: Answer } | null;
}

export function judge({ before, installed, removed, answers }: Observed): Record<HostCheckId, HostCheck> {
  const checks = { discovery: judgeDiscovery(before, installed), uninstall: notTested('The host never listed the skill, so its removal shows nothing.') };
  if (checks.discovery.state === 'pass') {
    checks.uninstall = removed.names === null
      ? notTested('The host gave no list that could be read after the removal.')
      : removed.names.includes(SKILL)
        ? listed('fail', 'The host still lists the skill after its files were removed.', removed)
        : listed('pass', 'A new session no longer lists the skill.', removed);
  }
  return { ...checks, ...judgeAnswers(answers) };
}

function judgeDiscovery(before: Listing, installed: Listing): HostCheck {
  if (before.names === null || installed.names === null) return notTested('The host gave no list of skills that could be read.');
  if (before.names.includes(SKILL)) return notTested('The host already listed a skill with this name before the install.');
  return installed.names.includes(SKILL)
    ? listed('pass', 'The host lists the skill after the install, and did not before.', installed)
    : listed('fail', 'The host does not list the installed skill.', installed);
}

function listed(state: 'pass' | 'fail', reason: string, { observation, names }: Listing): HostCheck {
  // Other names are the user's business and stay out of the evidence.
  return { state, reason, proof: { ...observation, excerpt: `listed: ${JSON.stringify(names?.filter((name) => name === SKILL))}`, tokens: null } };
}

function judgeAnswers(answers: Observed['answers']): Pick<Record<HostCheckId, HostCheck>, 'explicitInvocation' | 'implicitActivation' | 'resourceLoading' | 'outputCorrectness'> {
  if (!answers) {
    const skipped = notTested('No prompt was sent. Run again with --invoke on a signed-in host.');
    return { explicitInvocation: skipped, implicitActivation: skipped, resourceLoading: skipped, outputCorrectness: skipped };
  }
  const { explicit, implicit } = answers;
  const used = [{ ...explicit, question: EXPLICIT }, { ...implicit, question: IMPLICIT }].filter(({ run }) => run.error === null && run.text.includes(FROM_SKILL));

  const over = (good: (item: (typeof used)[number]) => boolean, pass: string, fail: string): HostCheck => {
    if (used.length === 0) return notTested('No answer showed that the skill was used.');
    const wrong = used.find((item) => !good(item));
    return wrong ? judged('fail', fail, wrong) : judged('pass', `${pass} (${used.length} of 2 answers used the skill)`, used[0]);
  };
  return {
    explicitInvocation: ran(explicit, () => explicit.run.text.includes(FROM_SKILL)
      ? judged('pass', 'Called by name, the host answered with a word that only SKILL.md has.', explicit)
      : judged('fail', 'Called by name, the host answered without anything from SKILL.md.', explicit)),
    implicitActivation: ran(implicit, () => {
      if (!implicit.run.text.includes(FROM_SKILL)) return judged('fail', 'Asked a question that fits the skill, the host answered without it.', implicit);
      if (implicit.run.skills === null) return judged('pass', 'The answer has a word that only SKILL.md has. This host does not report whether it chose the skill or came across the file.', implicit);
      return implicit.run.skills.includes(SKILL)
        ? judged('pass', 'The host chose the skill by itself and says so in its events.', implicit)
        : judged('fail', 'The host read the file but never started the skill.', implicit);
    }),
    resourceLoading: over(({ run, question }) => run.text.includes(question.word), 'The answers have a word that only the linked file has', 'The answer lacks the word from the linked file.'),
    outputCorrectness: over(({ run, question }) => run.text.trim() === answer(question), 'The answers are exactly what the skill asks for', 'The answer is not exactly what the skill asks for.'),
  };
}

function ran({ run }: Answer, judgement: () => HostCheck): HostCheck {
  // The host's own words can name an account, so they are not repeated here.
  return run.error === null ? judgement() : notTested('The host reported an error instead of an answer.');
}

function judged(state: 'pass' | 'fail', reason: string, { observation, run }: Answer): HostCheck {
  return { state, reason, proof: { ...observation, excerpt: run.text.slice(0, 200), tokens: run.tokens } };
}
