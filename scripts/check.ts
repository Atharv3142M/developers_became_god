#!/usr/bin/env node
// Local validation for contributors and agents, run before a push.
//
//   npm run check        fast: type check, then the tests the change can affect
//   npm run check:full   the checks CI runs (Linux, one Node.js version)
//
// Every step is a Node.js process, so the same command works on Windows, macOS
// and Linux. Exit codes: 0 all steps passed, 1 a step failed, 2 usage or setup
// problem (for example node_modules is missing).

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? 'fast';

const ALL_TESTS = ['--test', 'test/*.test.mjs', 'test/*.test.ts'];
const TOP_LEVEL_TEST = /^test\/[^/]+\.test\.(ts|mjs)$/;
const DOCS_TEST = 'test/docs.test.ts';

type Result = { name: string; ok: boolean; seconds: number; detail: string };
const results: Result[] = [];

function usage(problem: string): never {
  console.error(`check: ${problem}`);
  console.error('usage: node scripts/check.ts [fast|full]   (npm run check | npm run check:full)');
  process.exit(2);
}

function setupProblem(problem: string): never {
  console.error(`check: ${problem}`);
  process.exit(2);
}

function requireSetup(): void {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 18)) {
    setupProblem(`Node.js 22.18 or newer is required, this is ${process.versions.node}.`);
  }
  if (!existsSync(join(root, 'node_modules', 'typescript', 'bin', 'tsc'))) {
    setupProblem('dependencies are not installed. Run "npm ci --ignore-scripts" first.');
  }
}

// Runs one step and prints its output. A step that cannot start counts as failed.
function step(name: string, run: () => ReturnType<typeof spawnSync>): void {
  console.log(`\n==> ${name}`);
  const started = Date.now();
  const outcome = run();
  const seconds = (Date.now() - started) / 1000;
  const ok = outcome.status === 0;
  let detail = `exit ${outcome.status ?? 'none'}`;
  if (outcome.error) detail = `could not start: ${outcome.error.message}`;
  else if (outcome.signal) detail = `stopped by signal ${outcome.signal}`;
  results.push({ name, ok, seconds, detail });
}

function node(name: string, args: string[]): void {
  step(name, () => spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' }));
}

function npm(name: string, args: string[]): void {
  // On Windows npm is a .cmd file, which Node cannot start without a shell.
  const isWindows = process.platform === 'win32';
  step(name, () => spawnSync('npm', args, { cwd: root, stdio: 'inherit', shell: isWindows }));
}

function git(args: string[]): string | null {
  const outcome = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return outcome.status === 0 ? outcome.stdout : null;
}

// Files that differ from the merge base with main, including uncommitted and
// untracked files. Returns null when git cannot answer, so the caller runs everything.
function changedFiles(): string[] | null {
  const base = git(['merge-base', 'HEAD', 'origin/main']) ?? git(['merge-base', 'HEAD', 'main']);
  if (base === null) return null;
  const tracked = git(['diff', '--name-only', '--no-renames', base.trim()]);
  const untracked = git(['ls-files', '--others', '--exclude-standard']);
  if (tracked === null || untracked === null) return null;
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')])].filter(Boolean);
}

type Selection = { tests: string[] | 'all'; reason: string };

// Conservative on purpose: a change runs only the tests it can affect when the
// change is limited to test files or documentation. Anything else, including
// source, scripts, packaging, workflows and dependencies, runs every test.
function selectTests(): Selection {
  const changed = changedFiles();
  if (changed === null) {
    return { tests: 'all', reason: 'git could not compare against main, so every test runs' };
  }
  if (changed.length === 0) {
    return { tests: 'all', reason: 'no changes against main, so every test runs' };
  }
  const existing = changed.filter((file) => existsSync(join(root, file)));
  if (changed.every((file) => TOP_LEVEL_TEST.test(file))) {
    return { tests: existing, reason: `${changed.length} test file(s) changed` };
  }
  if (changed.every((file) => file.endsWith('.md') || file.startsWith('docs/'))) {
    return { tests: [DOCS_TEST], reason: `documentation only (${changed.length} file(s))` };
  }
  const trigger = changed.find((file) => !file.endsWith('.md') && !file.startsWith('docs/') && !TOP_LEVEL_TEST.test(file));
  return { tests: 'all', reason: `${trigger} can affect other tests, so every test runs` };
}

function runFast(): void {
  node('type check', ['node_modules/typescript/bin/tsc', '-p', '.']);

  const plan = selectTests();
  if (plan.tests === 'all') {
    console.log(`\nTest selection: all tests. ${plan.reason}.`);
    node('tests (all)', ALL_TESTS);
  } else if (plan.tests.length === 0) {
    console.log(`\nTest selection: none. ${plan.reason}.`);
  } else {
    console.log(`\nTest selection: ${plan.tests.length} file(s). ${plan.reason}.`);
    node('tests (affected)', ['--test', ...plan.tests]);
  }
}

// Mirrors the Linux steps of .github/workflows/ci.yml that run without the network
// or publishing. Other operating systems and Node.js versions run only in CI.
function runFull(): void {
  node('tests (all)', ALL_TESTS);
  node('type check', ['node_modules/typescript/bin/tsc', '-p', '.']);
  node('package plugins', ['scripts/package-plugin.ts']);
  node('smoke-test npm package', ['scripts/smoke-npm.ts']);
  node('release check', ['scripts/release-check.ts']);
  node('demo lifecycle', ['scripts/demo-lifecycle.ts']);
  npm('npm audit (lockfile)', ['audit', '--package-lock-only']);
}

function summarize(): boolean {
  const failed = results.filter((result) => !result.ok);
  console.log('\nSummary');
  for (const result of results) {
    const status = result.ok ? 'PASS' : 'FAIL';
    console.log(`  ${status}  ${result.name} (${result.seconds.toFixed(1)}s${result.ok ? '' : `, ${result.detail}`})`);
  }
  if (failed.length === 0) {
    console.log(`\nAll ${results.length} step(s) passed on Node.js ${process.versions.node}.`);
    if (mode === 'full') console.log('CI also runs other Node.js versions and Windows and macOS; those run only in CI.');
    return true;
  }
  console.log(`\n${failed.length} of ${results.length} step(s) failed: ${failed.map((result) => result.name).join(', ')}.`);
  console.log('Fix the failing step and run the command again. Output above shows the failure.');
  return false;
}

if (mode !== 'fast' && mode !== 'full') usage(`unknown mode "${mode}"`);
requireSetup();
console.log(`check ${mode} on Node.js ${process.versions.node}`);
if (mode === 'fast') runFast();
else runFull();
process.exitCode = summarize() ? 0 : 1;
