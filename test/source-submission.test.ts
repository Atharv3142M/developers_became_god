import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_BODY_BYTES, parseIssueForm, validateSubmission } from '../scripts/validate-source-submission.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';

function form(overrides: Partial<Record<'repo' | 'sha' | 'license' | 'evidence' | 'box', string>> = {}): string {
  const v = {
    repo: 'owner/skills',
    sha: SHA,
    license: 'Apache-2.0, LICENSE',
    evidence: 'The sibling skill is required by line 4 of SKILL.md.',
    box: 'x',
    ...overrides,
  };
  return [
    '### Public GitHub repository (owner/name)',
    '',
    v.repo,
    '',
    '### Full 40-character commit SHA',
    '',
    v.sha,
    '',
    '### License the repository declares, and the file that declares it',
    '',
    v.license,
    '',
    '### What should DBG report?',
    '',
    v.evidence,
    '',
    '### Publisher',
    '',
    '- [ ] I maintain this repository',
    '',
    '### Before you submit',
    '',
    `- [${v.box}] I have not pasted secrets, tokens, private paths or whole skill bodies`,
    '',
  ].join('\n');
}

test('a complete form is valid and its fields are returned', () => {
  const result = validateSubmission(form());
  assert.equal(result.isSubmission, true);
  assert.deepEqual(result.problems, []);
  assert.equal(result.repository, 'owner/skills');
  assert.equal(result.commit, SHA);
  assert.equal(result.license, 'Apache-2.0');
});

test('text that is not a source form is left alone', () => {
  assert.deepEqual(validateSubmission('Something about the scanner.'), { isSubmission: false, problems: [] });
});

test('a branch or tag is not a commit', () => {
  assert.match(validateSubmission(form({ sha: 'main' })).problems.join('\n'), /full 40-character/);
  assert.match(validateSubmission(form({ sha: SHA.toUpperCase() })).problems.join('\n'), /full 40-character/);
});

test('a URL or a bad name is not an owner/name', () => {
  assert.match(
    validateSubmission(form({ repo: 'https://github.com/owner/skills' })).problems.join('\n'),
    /owner\/name|not a GitHub/,
  );
  assert.match(validateSubmission(form({ repo: 'owner/../etc' })).problems.join('\n'), /not a GitHub|owner\/name/);
});

test('the license must be a known SPDX id', () => {
  assert.match(validateSubmission(form({ license: 'Custom terms' })).problems.join('\n'), /not an SPDX id/);
  assert.match(validateSubmission(form({ license: '_No response_' })).problems.join('\n'), /license is missing/);
});

test('the no-secrets box must be ticked', () => {
  assert.match(validateSubmission(form({ box: ' ' })).problems.join('\n'), /not ticked/);
});

test('a credential in the text is reported by kind, never echoed', () => {
  const token = `ghp_${'a'.repeat(36)}`;
  const result = validateSubmission(form({ evidence: `see ${token}` }));
  assert.match(result.problems.join('\n'), /GitHub token/);
  assert.ok(!result.problems.join('\n').includes(token));
});

test('an oversized body is refused before it is parsed', () => {
  const result = validateSubmission(form({ evidence: 'x'.repeat(MAX_BODY_BYTES) }));
  assert.match(result.problems.join('\n'), /larger than/);
});

test('sections are read as plain text, with CRLF line endings', () => {
  const sections = parseIssueForm(form().replace(/\n/g, '\r\n'));
  assert.equal(sections.get('Full 40-character commit SHA'), SHA);
});
