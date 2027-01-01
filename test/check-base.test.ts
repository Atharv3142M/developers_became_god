import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseBase, type Git } from '../scripts/check-base.ts';

// A fake git that knows only the refs listed in `known`, mapping each to a sha.
function fakeGit(known: Record<string, string>, calls: string[][] = []): Git {
  return (args) => {
    calls.push(args);
    const spec = args.at(-1) ?? '';
    if (args[0] !== 'rev-parse' || !spec.endsWith('^{commit}')) return null;
    const sha = known[spec.slice(0, -'^{commit}'.length)];
    return sha === undefined ? null : `${sha}\n`;
  };
}

const refs = { 'origin/main': 'a'.repeat(40), main: 'b'.repeat(40), 'origin/website': 'c'.repeat(40) };

test('default base is origin/main when it exists', () => {
  const choice = chooseBase(undefined, fakeGit(refs));
  assert.deepEqual(choice, { kind: 'ok', ref: 'origin/main', sha: 'a'.repeat(40), source: 'default' });
});

test('default base falls back to main when there is no origin', () => {
  const choice = chooseBase(undefined, fakeGit({ main: refs.main }));
  assert.deepEqual(choice, { kind: 'ok', ref: 'main', sha: 'b'.repeat(40), source: 'default' });
});

test('default base is none when neither exists, so every test runs', () => {
  assert.deepEqual(chooseBase(undefined, fakeGit({})), { kind: 'ok', ref: null, sha: null, source: 'default' });
});

test('DBG_CHECK_BASE selects another base and is passed to git as one argument', () => {
  const calls: string[][] = [];
  const choice = chooseBase('origin/website', fakeGit(refs, calls));
  assert.deepEqual(choice, {
    kind: 'ok',
    ref: 'origin/website',
    sha: 'c'.repeat(40),
    source: 'DBG_CHECK_BASE',
  });
  assert.deepEqual(calls, [['rev-parse', '--verify', '--quiet', 'origin/website^{commit}']]);
});

test('DBG_CHECK_BASE refuses a name that is not a commit in the clone', () => {
  const choice = chooseBase('origin/websit', fakeGit(refs));
  assert.equal(choice.kind, 'refused');
  assert.match(choice.kind === 'refused' ? choice.problem : '', /does not name a commit/);
});

test('DBG_CHECK_BASE refuses empty, option-like and spaced values', () => {
  for (const bad of ['', '--output=/tmp/x', '-h', 'origin/main extra', 'main\nrm']) {
    const choice = chooseBase(bad, fakeGit(refs));
    assert.equal(choice.kind, 'refused', `expected refusal for ${JSON.stringify(bad)}`);
  }
});
