#!/usr/bin/env node
// dbg-skills: `scan` and the project commands. `registry` has its own help.

import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { describePassport, makePassport } from './evidence/passport.ts';
import { startMcpHttp } from './mcp/http.ts';
import { localContext, serveStdio } from './mcp/server.ts';
import { PROJECT_COMMANDS, PROJECT_USAGE, projectMain } from './project/cli.ts';
import { GitHubProvider } from './providers/github.ts';
import { main as registryMain } from './registry/cli.ts';
import { ScanError, toSafeError } from './scanner/errors.ts';
import { collectLicenseEvidence } from './scanner/license.ts';
import { scanRepository, serializeScan } from './scanner/scan.ts';
import { SECURITY_USAGE, securityMain } from './security/cli.ts';
import { parseSecurityReports } from './security/saved.ts';
import { TRUST_USAGE, trustMain } from './trust/cli.ts';
import type { Recipe, ScanResult, SourceProvider } from './scanner/types.ts';
import { PACKAGE_VERSION } from './version.ts';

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

Usage: dbg-skills license <owner/name> --ref <branch|tag|sha> [--output <file>]

Prints the license evidence found for each skill at one commit
(dbg.license/v1). It reports evidence, not permission to use or share a skill.

Usage: dbg-skills passport <owner/name> --ref <branch|tag|sha> --skill <name|path>
         [--recipe <file>] [--security <file>] [--json] [--output <file>]

Shows everything known about one skill at one commit: digests, license evidence,
what it does beyond instructions, static findings and what nobody has checked.
--security adds what saved reports from "dbg-skills security" say.
--json and --output give dbg.passport/v1. A finding is a line to read, not proof
of harm, and no finding is not proof of safety.

${PROJECT_USAGE}

${TRUST_USAGE}

${SECURITY_USAGE}

Registry commands: dbg-skills registry --help

Usage: dbg-skills --version

Usage: dbg-skills mcp [--data <dir>] [--port <n> [--public-host <name>]]

A read-only MCP server over stdin and stdout, for the local catalog. A host
such as Claude Code or Codex starts it. With --port it answers HTTP on
127.0.0.1 instead, for a TLS proxy that forwards <name>. See docs/mcp.md.

Set GITHUB_TOKEN to raise the GitHub API rate limit.`;

export async function main(argv: string[], provider?: SourceProvider): Promise<number> {
  if (argv.length === 1 && argv[0] === '--version') {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    return 0;
  }
  if (argv[0] === 'registry') return registryMain(argv.slice(1));
  if (argv[0] === 'trust') return trustMain(argv.slice(1));
  if (argv[0] === 'security') return securityMain(argv.slice(1), provider);
  if (PROJECT_COMMANDS.includes(argv[0]) && !argv.includes('--help') && !argv.includes('-h'))
    return projectMain(argv, provider);
  const PARSE = {
    allowPositionals: true,
    options: {
      ref: { type: 'string' },
      recipe: { type: 'string' },
      select: { type: 'string' },
      previous: { type: 'string' },
      output: { type: 'string' },
      skill: { type: 'string' },
      json: { type: 'boolean' },
      security: { type: 'string' },
      data: { type: 'string' },
      port: { type: 'string' },
      'public-host': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  } as const;
  let parsed: ReturnType<typeof parseArgs<typeof PARSE>>;
  try {
    parsed = parseArgs({ args: argv, ...PARSE });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Invalid arguments.'}\n\n${USAGE}\n`);
    return 2;
  }
  const [command, repository, ...rest] = parsed.positionals;
  if (parsed.values.help || command === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const { data, port, 'public-host': publicHost, ...others } = parsed.values;
  if (command === 'mcp' && !repository && Object.keys(others).length === 0) {
    const context = localContext(resolve(data ?? '.dbg-registry'));
    if (port === undefined && publicHost === undefined) {
      await serveStdio(context);
      return 0;
    }
    try {
      if (!/^\d{1,5}$/.test(port ?? '') || Number(port) > 65535)
        throw new ScanError('invalid-input', '--port must be a number from 0 to 65535.');
      await context(); // Fail now, not on the first request.
      const { url } = await startMcpHttp(context, { port: Number(port), publicHost });
      process.stdout.write(`MCP server: ${url}\nPress Ctrl+C to stop.\n`);
    } catch (error) {
      const busy = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      process.stderr.write(`dbg-skills: ${busy ? `port ${port} is already in use` : toSafeError(error).message}\n`);
      return 1;
    }
    await new Promise(() => undefined);
  }
  if (command === 'mcp' || data !== undefined || port !== undefined || publicHost !== undefined) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const { skill, json } = parsed.values;
  const passport = command === 'passport' && skill && !parsed.values.select && !parsed.values.previous;
  if (!passport && (skill !== undefined || json || parsed.values.security !== undefined)) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const { recipe: withRecipe, select: withSelect, previous: withPrevious } = parsed.values;
  const licenseOnly = command === 'license' && !withRecipe && !withSelect && !withPrevious;
  if ((command !== 'scan' && !licenseOnly && !passport) || !repository || rest.length > 0 || !parsed.values.ref) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  try {
    if (licenseOnly) {
      const report = await collectLicenseEvidence({
        provider: provider ?? new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined }),
        repository,
        ref: parsed.values.ref,
      });
      await print(`${JSON.stringify(report, null, 2)}\n`, parsed.values.output);
      return 0;
    }
    const recipe = parsed.values.recipe ? ((await readJsonFile(parsed.values.recipe, 'recipe')) as Recipe) : null;
    if (passport) {
      const result = await makePassport({
        provider: provider ?? new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined }),
        repository,
        ref: parsed.values.ref,
        skill,
        recipe,
        security: parsed.values.security
          ? parseSecurityReports(await readTextFile(parsed.values.security, 'security report'))
          : null,
      });
      await print(
        json || parsed.values.output ? `${JSON.stringify(result, null, 2)}\n` : describePassport(result),
        parsed.values.output,
      );
      return 0;
    }
    const previous = parsed.values.previous
      ? ((await readJsonFile(parsed.values.previous, 'previous scan')) as ScanResult)
      : null;
    const select = parsed.values.select
      ? parsed.values.select
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    const result = await scanRepository({
      provider: provider ?? new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined }),
      repository,
      ref: parsed.values.ref,
      recipe,
      select,
      previous,
    });
    await print(serializeScan(result), parsed.values.output);
    return 0;
  } catch (error) {
    const safe = toSafeError(error);
    process.stderr.write(`${JSON.stringify({ schemaVersion: 'dbg.error/v1', error: safe })}\n`);
    return 1;
  }
}

async function print(json: string, output: string | undefined): Promise<void> {
  if (output) await writeFile(output, json, 'utf8');
  else process.stdout.write(json);
}

async function readTextFile(path: string, what: string): Promise<string> {
  return readFile(path, 'utf8').catch(() => {
    throw new ScanError('invalid-input', `Could not read the ${what} file.`);
  });
}

async function readJsonFile(path: string, what: string): Promise<unknown> {
  const text = await readTextFile(path, what);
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
