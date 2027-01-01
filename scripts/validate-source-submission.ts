// Checks the text of a "Source layout or pack recipe" issue before a person reads it.
//
//   node scripts/validate-source-submission.ts --body-file <file> [--summary <file>]
//
// It reads the issue body as plain text. It never clones, fetches, installs or
// runs the repository named in it, never follows a URL in it, and needs no token.
// It checks the form's shape, the owner/name, the full commit SHA, the declared
// license and credential patterns. A check that cannot be made is reported as a
// problem, not a pass. Exit codes: 0 valid or not a submission form, 1 problems
// found, 2 usage or read error.

import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { parseRepository } from '../src/scanner/input.ts';
import { KNOWN_IDS } from '../src/scanner/license.ts';
import { ScanError } from '../src/scanner/errors.ts';
import { SECRET_PATTERNS } from './secret-scan.ts';

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_EVIDENCE_CHARS = 4000;

const HEADINGS = {
  repo: 'Public GitHub repository',
  sha: 'Full 40-character commit SHA',
  license: 'License the repository declares',
  evidence: 'What should DBG report?',
  confirm: 'I have not pasted secrets',
} as const;

export interface Submission {
  isSubmission: boolean;
  problems: string[];
  repository?: string;
  commit?: string;
  license?: string;
}

/** Splits a GitHub issue-form body into its `### Label` sections. Plain text only. */
export function parseIssueForm(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  let label: string | null = null;
  let lines: string[] = [];
  const flush = () => {
    if (label !== null) sections.set(label, lines.join('\n').trim());
  };
  for (const line of body.replace(/\r\n/g, '\n').split('\n')) {
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flush();
      label = heading[1];
      lines = [];
    } else if (label !== null) {
      lines.push(line);
    }
  }
  flush();
  return sections;
}

function findSection(sections: Map<string, string>, prefix: string): string | undefined {
  for (const [label, value] of sections) if (label.startsWith(prefix)) return value;
  return undefined;
}

/** A form value of `_No response_` or empty counts as missing. */
function answer(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  return text === '' || text === '_No response_' ? undefined : text;
}

export function validateSubmission(body: string): Submission {
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
    return { isSubmission: true, problems: [`The issue is larger than ${MAX_BODY_BYTES} bytes. Shorten it.`] };
  }
  const sections = parseIssueForm(body);
  const hasAny = [HEADINGS.repo, HEADINGS.sha, HEADINGS.license, HEADINGS.evidence].some(
    (prefix) => findSection(sections, prefix) !== undefined,
  );
  if (!hasAny) return { isSubmission: false, problems: [] };

  const problems: string[] = [];
  const result: Submission = { isSubmission: true, problems };

  const repo = answer(findSection(sections, HEADINGS.repo));
  if (repo === undefined) problems.push('The repository is missing.');
  else {
    try {
      const { owner, name } = parseRepository(repo);
      if (`${owner}/${name}` !== repo) problems.push('The repository must be written as owner/name, without a URL.');
      else result.repository = `${owner}/${name}`;
    } catch (error) {
      problems.push(
        error instanceof ScanError
          ? `The repository is not a GitHub owner/name: ${error.message}`
          : 'The repository is not a GitHub owner/name.',
      );
    }
  }

  const sha = answer(findSection(sections, HEADINGS.sha));
  if (sha === undefined) problems.push('The commit SHA is missing.');
  else if (!/^[0-9a-f]{40}$/.test(sha))
    problems.push('The commit must be the full 40-character lowercase SHA. Branch and tag names are not accepted.');
  else result.commit = sha;

  const license = answer(findSection(sections, HEADINGS.license));
  if (license === undefined) problems.push('The declared license is missing.');
  else {
    const id = license.split(/[,\s(]/)[0];
    if (!(KNOWN_IDS as readonly string[]).includes(id))
      problems.push(
        `The license "${id}" is not an SPDX id that DBG records. Give the SPDX id, such as Apache-2.0 or MIT, and the file that declares it.`,
      );
    else result.license = id;
  }

  const evidence = answer(findSection(sections, HEADINGS.evidence));
  if (evidence === undefined) problems.push('"What should DBG report?" is empty.');
  else if (evidence.length > MAX_EVIDENCE_CHARS)
    problems.push(`"What should DBG report?" is longer than ${MAX_EVIDENCE_CHARS} characters.`);

  const confirmed = [...body.matchAll(/^\s*-\s*\[([ xX])\]\s*I have not pasted secrets/gm)].some(
    (match) => match[1] !== ' ',
  );
  if (!confirmed)
    problems.push(
      'The confirmation box "I have not pasted secrets, tokens, private paths or whole skill bodies" is not ticked.',
    );

  for (const [kind, pattern] of SECRET_PATTERNS) {
    if (pattern.test(body))
      problems.push(`The text contains something that looks like a ${kind}. Remove it, and rotate it if it is real.`);
  }

  return result;
}

function report(result: Submission): string {
  if (!result.isSubmission) return 'Not a source submission form. Nothing to check.';
  if (result.problems.length === 0)
    return `Valid submission. Repository ${result.repository}, commit ${result.commit}, license ${result.license}. Nothing was cloned or run.`;
  return ['The submission needs changes:', ...result.problems.map((problem) => `- ${problem}`)].join('\n');
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { 'body-file': { type: 'string' }, summary: { type: 'string' } },
    strict: true,
  });
  if (!values['body-file']) {
    console.error('usage: node scripts/validate-source-submission.ts --body-file <file> [--summary <file>]');
    return 2;
  }
  let body: string;
  try {
    body = await readFile(values['body-file'], 'utf8');
  } catch {
    console.error('The body file could not be read.');
    return 2;
  }
  const result = validateSubmission(body);
  const text = report(result);
  console.log(text);
  if (values.summary) await writeFile(values.summary, `${text}\n`, 'utf8');
  return result.problems.length === 0 ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('validate-source-submission.ts')) {
  process.exitCode = await main();
}
