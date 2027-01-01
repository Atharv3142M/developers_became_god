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
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? 'fast';

const ALL_TESTS = ['--test', 'test/*.test.mjs', 'test/*.test.ts'];
const TOP_LEVEL_TEST = /^test\/[^/]+\.test\.(ts|mjs)$/;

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

// Conservative on purpose. Only a change made of existing top-level test files runs
// fewer tests. Anything else runs every test, because a test may read any other file:
// documentation, fixtures, source, scripts, packaging, workflows, dependencies.
// A deleted file counts as a change to something the tests may read, so it runs everything.
function selectTests(changed: string[] | null): Selection {
  if (changed === null) {
    return {
      tests: 'all',
      reason: 'git could not compare against main, so every test runs',
    };
  }
  if (changed.length === 0) {
    return {
      tests: 'all',
      reason: 'no changes against main, so every test runs',
    };
  }
  const missing = changed.filter((file) => !existsSync(join(root, file)));
  if (missing.length > 0) {
    return {
      tests: 'all',
      reason: `${missing[0]} was deleted or moved, so every test runs`,
    };
  }
  const other = changed.find((file) => !TOP_LEVEL_TEST.test(file));
  if (other !== undefined) {
    return {
      tests: 'all',
      reason: `${other} may be read by other tests, so every test runs`,
    };
  }
  return { tests: changed, reason: `${changed.length} test file(s) changed` };
}

// Formatting and lint apply to changed files only. The repository has not been
// reformatted yet, so checking every file would fail on code this change did not touch.
const BIOME_FILES = /\.(ts|mjs|js|json)$/;

// Patterns for credentials that must never be committed. Only the file and the
// pattern name are printed, never the matched text.
const SECRET_PATTERNS: [string, RegExp][] = [
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Stripe live key', /\b[sr]k_live_[0-9a-zA-Z]{16,}/],
];
const MAX_SCANNED_BYTES = 1_000_000;

function lintChanged(changed: string[] | null): void {
  if (changed === null) {
    record('lint and format (changed files)', false, 0, 'git could not list changed files');
    return;
  }
  const files = changed.filter((file) => BIOME_FILES.test(file) && existsSync(join(root, file)));
  if (files.length === 0) {
    console.log('\n==> lint and format (changed files)\nNo changed JavaScript, TypeScript or JSON files.');
    record('lint and format (changed files)', true, 0, 'no files');
    return;
  }
  node('lint and format (changed files)', ['node_modules/@biomejs/biome/bin/biome', 'check', ...files]);
}

function scanForSecrets(changed: string[] | null): void {
  const name = 'secret scan (changed files)';
  if (changed === null) {
    record(name, false, 0, 'git could not list changed files');
    return;
  }
  console.log(`\n==> ${name}`);
  const started = Date.now();
  const findings: string[] = [];
  let scanned = 0;
  for (const file of changed) {
    const path = join(root, file);
    if (!existsSync(path) || statSync(path).size > MAX_SCANNED_BYTES) continue;
    const bytes = readFileSync(path);
    if (bytes.includes(0)) continue; // binary
    const text = bytes.toString('utf8');
    scanned++;
    for (const [label, pattern] of SECRET_PATTERNS) {
      if (pattern.test(text)) findings.push(`${file}: looks like a ${label}`);
    }
  }
  for (const finding of findings) console.log(finding);
  record(
    name,
    findings.length === 0,
    (Date.now() - started) / 1000,
    `${findings.length} finding(s) in ${scanned} file(s)`,
  );
}

function record(name: string, ok: boolean, seconds: number, detail: string): void {
  results.push({ name, ok, seconds, detail });
}

function runFast(): void {
  const changed = changedFiles();
  node('type check', ['node_modules/typescript/bin/tsc', '-p', '.']);
  lintChanged(changed);
  scanForSecrets(changed);

  const plan = selectTests(changed);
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
  const changed = changedFiles();
  lintChanged(changed);
  scanForSecrets(changed);
  node('tests (all)', ALL_TESTS);
  node('type check', ['node_modules/typescript/bin/tsc', '-p', '.']);
  node('package plugins', ['scripts/package-plugin.ts']);
  node('smoke-test npm package', ['scripts/smoke-npm.ts']);
  // release-check needs npm_execpath, which only "npm run" sets, as in CI.
  npm('release check', ['run', 'release:check']);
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
    if (mode === 'full')
      console.log('CI also runs other Node.js versions and Windows and macOS; those run only in CI.');
    return true;
  }
  console.log(
    `\n${failed.length} of ${results.length} step(s) failed: ${failed.map((result) => result.name).join(', ')}.`,
  );
  console.log('Fix the failing step and run the command again. Output above shows the failure.');
  return false;
}

if (mode !== 'fast' && mode !== 'full') usage(`unknown mode "${mode}"`);
requireSetup();
console.log(`check ${mode} on Node.js ${process.versions.node}`);
if (mode === 'fast') runFast();
else runFull();
process.exitCode = summarize() ? 0 : 1;
