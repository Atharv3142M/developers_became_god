// Runs one project change and kills its own process at the chosen step, so the
// tests see what a real crash leaves behind.
// node crash.ts <apply|revert> <root> <cache> <plan file> <step number>

import { readFileSync } from 'node:fs';
import { ContentStore } from '../../src/project/content.ts';
import { parsePlan } from '../../src/project/plan.ts';
import { applyPlan, revert } from '../../src/project/transaction.ts';

const [mode, root, cache, plan, stopAt] = process.argv.slice(2);
let steps = 0;
const context = {
  root,
  cache: new ContentStore(cache),
  provider: null,
  onStep: () => {
    steps += 1;
    if (steps === Number(stopAt)) process.kill(process.pid, 'SIGKILL');
  },
};
if (mode === 'apply') await applyPlan(context, parsePlan(readFileSync(plan, 'utf8')));
else await revert(context);
