// Tests whether a real host finds, runs and forgets a skill that dbg-skills
// installed. See docs/host-testing.md.

import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { checkEvidence, testHost } from './host-test.ts';
import { describeHostEvidence, validateHostEvidence } from '../src/hosts/evidence.ts';
import { isHostId } from '../src/project/hosts.ts';
import { ScanError } from '../src/scanner/errors.ts';

const USAGE = `Usage: node scripts/host-conformance.ts --host <claude-code|codex> [options]
       node scripts/host-conformance.ts --check <file> [--bin <command>]

Installs a small test skill in a temporary project and asks the host about it.
Without --invoke it only asks for the host's list of skills. No prompt is sent.

  --bin <command>   The host's command. Default: claude or codex.
  --invoke          Also send 2 short prompts. This uses your own sign-in and
                    counts towards your plan or bill.
  --model <name>    Model for the prompts.
  --budget-usd <n>  Claude Code only, with --invoke: the cap for each prompt.
                    Above 0, at most 1. Default 1.
  --output <file>   Save the evidence as JSON (dbg.host-evidence/v1).
  --check <file>    Say whether saved evidence still fits the host you have.

Exit codes: 0 done, 1 failed, 2 wrong usage, 3 a check failed or the evidence
is out of date.`;

const COMMANDS = { 'claude-code': 'claude', codex: 'codex' };

async function main(): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      options: {
        host: { type: 'string' },
        bin: { type: 'string' },
        output: { type: 'string' },
        check: { type: 'string' },
        invoke: { type: 'boolean' },
        model: { type: 'string' },
        'budget-usd': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const values = parsed.values as {
    host?: string;
    bin?: string;
    output?: string;
    check?: string;
    invoke?: boolean;
    model?: string;
    'budget-usd'?: string;
    help?: boolean;
  };
  const { host, bin, output, check, invoke, model, help } = values;
  const budgetText = values['budget-usd'];
  const budgetUsd = budgetText === undefined ? undefined : Number(budgetText);
  if (help) {
    console.log(USAGE);
    return 0;
  }
  if (budgetText !== undefined && (!invoke || host !== 'claude-code' || Number.isNaN(budgetUsd))) {
    console.error(USAGE);
    return 2;
  }
  if (
    check !== undefined
      ? host || output || invoke || model || budgetText !== undefined
      : !isHostId(host) || (model && !invoke)
  ) {
    console.error(USAGE);
    return 2;
  }
  if (check !== undefined) {
    const evidence = validateHostEvidence(JSON.parse(await readFile(check, 'utf8')));
    const reasons = await checkEvidence(evidence, [bin ?? COMMANDS[evidence.host.id]]);
    console.log(
      reasons.length === 0
        ? 'The evidence fits this host version and this test skill.'
        : `Out of date:\n${reasons.map((reason) => `- ${reason}`).join('\n')}`,
    );
    return reasons.length === 0 ? 0 : 3;
  }
  if (!isHostId(host)) return 2;
  if (invoke)
    console.log(`Sending 2 prompts with your own ${COMMANDS[host]} sign-in. This counts towards your plan or bill.`);
  const evidence = await testHost({ host, bin: [bin ?? COMMANDS[host]], invoke, model, budgetUsd });
  if (output) await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(describeHostEvidence(evidence));
  return Object.values(evidence.checks).some((item) => item.state === 'fail') ? 3 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof ScanError || error instanceof SyntaxError ? error.message : error);
  process.exitCode = 1;
}
