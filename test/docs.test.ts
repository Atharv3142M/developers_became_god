import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const files = [
  ...(await readdir(ROOT)).filter((name) => name.endsWith('.md')),
  ...(await readdir(join(ROOT, 'docs'), { recursive: true })).filter((name) => name.endsWith('.md')).map((name) => join('docs', name)),
  ...(await readdir(join(ROOT, 'recipes'), { recursive: true })).filter((name) => name.endsWith('.md')).map((name) => join('recipes', name)),
];
const pages = new Map(await Promise.all(files.map(async (path) => [normalize(path), (await readFile(join(ROOT, path), 'utf8')).replaceAll('\r\n', '\n')] as const)));

/** GitHub's anchor for a heading. */
function anchor(heading: string): string {
  return heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

function anchors(text: string): Set<string> {
  const prose = text.replace(/^```[\s\S]*?^```/gm, '');
  return new Set([...prose.matchAll(/^#{1,6}\s+(.+)$/gm)].map((match) => anchor(match[1])));
}

test('links between documents lead somewhere', () => {
  const broken: string[] = [];
  for (const [path, text] of pages) {
    for (const [, target] of text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(target)) continue;
      const [file, hash] = target.split('#');
      const resolved = file === '' ? path : normalize(join(dirname(path), file));
      if (!existsSync(join(ROOT, resolved))) broken.push(`${path}: ${target}`);
      else if (hash && pages.has(resolved) && !anchors(pages.get(resolved) as string).has(hash)) broken.push(`${path}: ${target}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('documented commands and options exist', async () => {
  const help = (...args: string[]) => {
    const run = spawnSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), ...args, '--help'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  const main = help();
  const registry = help('registry');
  const { scripts } = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const wrong: string[] = [];
  for (const [path, text] of pages) {
    const code = [...text.matchAll(/^```[a-z]*\n([\s\S]*?)^```/gm)].flatMap((match) => match[1].split('\n'))
      .concat([...text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/`([^`\n]+)`/g)].map((match) => match[1]));
    for (const line of code) {
      for (const [, name] of line.matchAll(/\bnpm run ([\w:-]+)/g)) if (!Object.hasOwn(scripts, name)) wrong.push(`${path}: ${line}`);
      const command = /(?:^|[;&|]\s*|\s--\s)dbg-skills\s+(.+)$/.exec(line.trim())?.[1];
      if (!command) continue;
      const words = command.replace(/"[^"]*"/g, 'TEXT').split(/\s+/);
      const inRegistry = words[0] === 'registry';
      const [usage, name] = inRegistry ? [registry, words[1]] : [main, words[0]];
      if (name && /^[a-z]/.test(name) && !new RegExp(`(^|dbg-skills )\\s*${name}\\b`, 'm').test(usage)) wrong.push(`${path}: ${line}`);
      for (const option of command.match(/--[a-z][a-z-]*/g) ?? []) if (!new RegExp(`${option}(?![a-z-])`).test(usage)) wrong.push(`${path}: ${option} in ${line}`);
    }
  }
  assert.deepEqual(wrong, []);
});
