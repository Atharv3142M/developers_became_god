#!/usr/bin/env node
// dbg-skills: `scan` and the project commands. `registry` has its own help.

import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PROJECT_COMMANDS, PROJECT_USAGE, projectMain } from './project/cli.ts';
import { GitHubProvider } from './providers/github.ts';
import { main as registryMain } from './registry/cli.ts';
import { ScanError, toSafeError } from './scanner/errors.ts';
import { scanRepository, serializeScan } from './scanner/scan.ts';
import type { Recipe, ScanResult, SourceProvider } from './scanner/types.ts';

const USAGE = `Usage: dbg-skills scan <owner/name> --ref <branch|tag|sha> [options]

Resolves the ref to one commit and prints versioned JSON (dbg.scan/v1) that
describes skills, packs, plugin manifests, hooks and observed dependencies.
Upstream files are read as data. Nothing from the repository is executed.

Options:
  --ref <ref>          Required. Branch, tag, refs/heads/…, refs/tags/… or full SHA.
  --recipe <file>      Reviewed pack recipe (dbg.recipe/v1) that closes known edges.
  --select <names>     Comma-separated skills to plan as a slice from the same commit.
  --previous <file>    Earlier scan of this source, to compare and dedupe.
  --output <file>      Write JSON to a file instead of stdout.

${PROJECT_USAGE}

Registry commands: dbg-skills registry --help

Set GITHUB_TOKEN to raise the GitHub API rate limit.`;

export async function main(argv: string[], provider?: SourceProvider): Promise<number> {
  if (argv[0] === 'registry') return registryMain(argv.slice(1));
  if (PROJECT_COMMANDS.includes(argv[0]) && !argv.includes('--help') && !argv.includes('-h')) return projectMain(argv, provider);
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        ref: { type: 'string' },
        recipe: { type: 'string' },
        select: { type: 'string' },
        previous: { type: 'string' },
        output: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Invalid arguments.'}\n\n${USAGE}\n`);
    return 2;
  }
  const [command, repository, ...rest] = parsed.positionals;
  if (parsed.values.help || command === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (command !== 'scan' || !repository || rest.length > 0 || !parsed.values.ref) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    const recipe = parsed.values.recipe ? ((await readJsonFile(parsed.values.recipe, 'recipe')) as Recipe) : null;
    const previous = parsed.values.previous ? ((await readJsonFile(parsed.values.previous, 'previous scan')) as ScanResult) : null;
    const select = parsed.values.select ? parsed.values.select.split(',').map((item) => item.trim()).filter(Boolean) : [];
    const result = await scanRepository({
      provider: provider ?? new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined }),
      repository,
      ref: parsed.values.ref,
      recipe,
      select,
      previous,
    });
    const json = serializeScan(result);
    if (parsed.values.output) await writeFile(parsed.values.output, json, 'utf8');
    else process.stdout.write(json);
    return 0;
  } catch (error) {
    const safe = toSafeError(error);
    process.stderr.write(`${JSON.stringify({ schemaVersion: 'dbg.error/v1', error: safe })}\n`);
    return 1;
  }
}

async function readJsonFile(path: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new ScanError('invalid-input', `Could not read the ${what} file.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ScanError('invalid-input', `The ${what} file is not valid JSON.`);
  }
}

function invokedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = await main(process.argv.slice(2));
}
