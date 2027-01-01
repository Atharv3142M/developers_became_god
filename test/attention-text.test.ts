import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeAttention } from '../site/model.ts';

test('a short, plain link target is kept', () => {
  const line = 'redis-docs-mcp: Link target ../../CHANGELOG.md does not exist at this commit.';
  assert.equal(sanitizeAttention(line), line);
});

test('a very long link target is replaced by a fixed sentence', () => {
  const line = `skill: Link target ${'a/'.repeat(200)}x.md leaves the repository.`;
  assert.equal(sanitizeAttention(line), 'skill: A link target leaves the repository.');
});

test('a link target with odd characters is replaced by a fixed sentence', () => {
  const line = 'skill: Link target a b<script>alert(1)</script> leaves the repository.';
  assert.equal(sanitizeAttention(line), 'skill: A link target leaves the repository.');
  const quoted = 'skill: Link target "x" does not exist at this commit.';
  assert.equal(sanitizeAttention(quoted), 'skill: A link target does not exist at this commit.');
});

test('a mention with odd characters in its name or path is replaced, and the line keeps its shape', () => {
  assert.equal(sanitizeAttention('Mentions "code-review" at skills/a/SKILL.md line 35. The target exists.'), 'Mentions "code-review" at skills/a/SKILL.md line 35. The target exists.');
  assert.equal(sanitizeAttention('Mentions "ev\u00e9<b>" at skills/a/SKILL.md line 3.'), 'Mentions "a name" at skills/a/SKILL.md line 3.');
  assert.equal(sanitizeAttention(`Mentions "ok" at ${'p/'.repeat(100)} line 3.`), 'Mentions "ok" at a file line 3.');
});

test('a shared file link with a long or odd target is replaced', () => {
  assert.equal(sanitizeAttention(`Shared file link ${'x'.repeat(200)} leaves the repository.`), 'A shared file link leaves the repository.');
});
