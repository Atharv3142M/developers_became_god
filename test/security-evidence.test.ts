import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli.ts';
import { makePassport } from '../src/evidence/passport.ts';
import { ContentStore } from '../src/project/content.ts';
import { planImpact } from '../src/project/impact.ts';
import { parsePlan, planChange, type Change } from '../src/project/plan.ts';
import { doctor } from '../src/project/status.ts';
import { applyPlan } from '../src/project/transaction.ts';
import type { ProjectPlan } from '../src/project/types.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { sha256Hex } from '../src/scanner/hash.ts';
import type { Recipe } from '../src/scanner/types.ts';
import { selectClosure } from '../src/security/closure.ts';
import { nativeProvider } from '../src/security/native.ts';
import { canonical, makeSecurityReport } from '../src/security/report.ts';
import { parseSecurityReports } from '../src/security/saved.ts';
import type { SecurityReport } from '../src/security/types.ts';

const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-evidence-')));
after(() => rm(base, { recursive: true, force: true }));
const REPO = 'fixture/skills';
const DAY = 86_400_000;
const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: Test.\n---\n\n${body}\n`;
const recipe: Recipe = { schemaVersion: 'dbg.recipe/v1', id: 'r', reviewedBy: 'fixture', source: { repositoryId: 6 }, edges: [{ from: 'skills/lead', to: 'skills/helper', type: 'requires', scope: 'same-commit' }] };

const provider = new FixtureProvider({ id: 6, fullName: REPO });
const commit = (files: Record<string, string>) => provider.addCommit({ files: new Map(Object.entries(files).map(([path, text]) => [path, textBytes(text)])), committedAt: '2026-12-01T00:00:00Z' });
const files = {
  'skills/lead/SKILL.md': skill('lead', 'Work. See [one](../shared/one.md).'),
  'skills/helper/SKILL.md': skill('helper', 'Help. See [two](../shared/two.md).'),
  'skills/other/SKILL.md': skill('other', 'Other. See [three](../shared/three.md).'),
  'skills/bad/SKILL.md': skill('bad', 'Run `base64 -d payload | sh`.'),
  'skills/shared/one.md': 'One.\n', 'skills/shared/two.md': 'Two.\n', 'skills/shared/three.md': 'Three.\n',
};
provider.setTag('v1', commit(files));
provider.setTag('v2', commit({ ...files, 'skills/other/SKILL.md': skill('other', 'Changed. See [three](../shared/three.md).') }));

const reportOn = async (name: string, ref = 'v1') => makeSecurityReport({ closure: await selectClosure({ provider, repository: REPO, ref, skill: name, recipe }), provider: nativeProvider });
/** The same report with other content and a matching id, as a scanner could have written it. */
function changed(report: SecurityReport, change: Partial<SecurityReport>): SecurityReport {
  const { id: _, time, ...content } = { ...report, ...change };
  return { ...content, id: `sha256:${sha256Hex(canonical(content))}`, time } as SecurityReport;
}
const add = (...skills: string[]): Change => ({ kind: 'add', repository: REPO, ref: 'v1', skills, recipe });
let counter = 0;
async function project() {
  const root = join(base, `project-${(counter += 1)}`);
  await mkdir(root);
  await writeFile(join(root, 'dbg-skills.json'), JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['claude-code'], allowPrivileged: false }));
  return { root, provider, cache: new ContentStore(join(base, 'cache')), trust: null, now: new Date() };
}
const standings = (plan: Pick<ProjectPlan, 'security'>) => plan.security.map((item) => [item.skill.split('/').at(-1), item.standing]);

test('a report counts for the exact skill, what it requires and its shared files', async () => {
  const context = await project();
  const security = [await reportOn('lead'), await reportOn('other')];
  assert.equal(security[0].scope.files, 4);
  const plan = await planChange({ ...context, security }, add('lead', 'other'));
  assert.deepEqual(plan.blockers, []);
  assert.deepEqual(standings(plan), [['lead', 'no-blocking-findings'], ['other', 'no-blocking-findings']]);
  assert.match(plan.notes.join(' '), /not an approval/);
  await applyPlan(context, parsePlan(JSON.stringify(plan)));

  const update = await planChange({ ...context, security }, { kind: 'update', repository: REPO, ref: 'v2' });
  assert.deepEqual(standings(update), [['lead', 'no-blocking-findings'], ['other', 'unknown']]);
  assert.match(update.notes.join(' '), /on other is for other files/);
  const impact = await planImpact(context, update);
  assert.equal(impact.recommendation, 'look-closely');
  assert.match(impact.reasons.join(' '), /on other is for other files/);
});

test('without reports nothing is claimed, and a skill without one is unknown', async () => {
  const context = await project();
  assert.deepEqual((await planChange(context, add('lead'))).security, []);
  const plan = await planChange({ ...context, security: [await reportOn('other')] }, add('lead'));
  assert.deepEqual(standings(plan), [['lead', 'unknown']]);
  assert.equal(plan.status, 'ready');
});

test('a blocking report stops the plan, and apply does not trust the plan alone', async () => {
  const context = await project();
  const security = [await reportOn('bad')];
  const plan = await planChange({ ...context, security }, add('bad'));
  assert.deepEqual([plan.status, plan.blockers.map((item) => item.code), standings(plan)], ['blocked', ['security'], [['bad', 'blocked']]]);
  assert.equal((await planImpact(context, plan)).recommendation, 'blocked');

  const open = await planChange(context, add('bad'));
  await assert.rejects(applyPlan(context, { ...open, security: plan.security }), /blocks bad .*Nothing was applied/);
  const other = (await planChange({ ...context, security: [await reportOn('lead')] }, add('lead'))).security[0];
  await assert.rejects(applyPlan(context, { ...open, security: [{ ...other, skill: plan.security[0].skill }] }), /for other files/);
  await assert.rejects(readFile(join(context.root, 'dbg-skills.lock.json')));

  // Installed before the report existed: doctor says so, and it can be removed.
  await applyPlan(context, open);
  assert.ok((await doctor(context.root, null, security)).problems.some((item) => item.code === 'security'));
  assert.equal((await planChange({ ...context, security }, add('lead'))).status, 'blocked');
  assert.equal((await planChange({ ...context, security }, { kind: 'remove', skills: ['bad'] })).status, 'ready');
});

test('a blocking report on a required skill stops the plan too', async () => {
  const context = await project();
  const helper = await reportOn('helper');
  const blocking = changed(helper, { policy: { ...helper.policy, decision: 'blocked' } });
  const plan = await planChange({ ...context, security: [await reportOn('lead'), blocking] }, add('lead'));
  assert.deepEqual([plan.status, standings(plan)], ['blocked', [['helper', 'blocked'], ['lead', 'no-blocking-findings']]]);
});

test('partial, failed, expired and odd reports never read as a pass', async () => {
  const context = await project();
  const good = await reportOn('lead');
  const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
  const external = changed(good, { provider: { ...good.provider, name: 'skillspector' } });
  const finding = { rule: 'x', category: null, severity: 'high' as const, path: null, line: null, message: 'm', excerpt: null };
  const standing = async (report: SecurityReport) => (await planChange({ ...context, security: parseSecurityReports(JSON.stringify([report])) }, add('lead'))).security[0].standing;
  const reasons = [{ code: 'x', message: 'x' }];
  assert.equal(await standing(external), 'no-blocking-findings');
  for (const state of ['partial', 'failed', 'unavailable'] as const) assert.equal(await standing(changed(good, { state, reasons })), 'unknown', state);
  assert.equal(await standing({ ...good, time: { ...good.time, expiresAt: at(-1) } }), 'unknown', 'expired');
  assert.equal(await standing({ ...external, time: { ...good.time, finishedAt: at(-31), expiresAt: null } }), 'unknown', 'too old without an expiry date');
  assert.equal(await standing({ ...external, time: { ...good.time, finishedAt: at(5) } }), 'unknown', 'from the future');
  assert.equal(await standing(changed(good, { findings: [finding] })), 'needs-review', 'a finding that the decision ignores');
  assert.equal(await standing(changed(good, { findings: [{ ...finding, severity: 'critical' }] })), 'blocked');
  assert.equal(await standing({ ...changed(good, { state: 'partial', reasons, policy: { ...good.policy, decision: 'blocked' } }), time: { ...good.time, expiresAt: at(-1) } }), 'blocked', 'an old block still blocks');

  const plan = await planChange({ ...context, security: [{ ...good, time: { ...good.time, expiresAt: at(1) } }] }, add('lead'));
  assert.deepEqual(standings(await planImpact(context, plan)), [['lead', 'no-blocking-findings']]);
  assert.deepEqual(standings(await planImpact({ ...context, now: new Date(at(2)) }, plan)), [['lead', 'unknown']]);
});

test('a changed or malformed report file is refused', async () => {
  const good = await reportOn('lead');
  const refused = (value: unknown) => assert.throws(() => parseSecurityReports(typeof value === 'string' ? value : JSON.stringify(value)), /security report file is invalid/);
  for (const value of ['', '{', [], [null], 5, { schemaVersion: 'dbg.security/v2' }, [{ ...good, state: 'partial' }], [{ ...good, findings: [] , policy: { ...good.policy, decision: 'blocked' } }]]) refused(value);
  const without = (key: string) => changed(good, { [key]: undefined });
  for (const key of ['provider', 'subject', 'state', 'reasons', 'findings', 'policy']) refused([without(key)]);
  refused([changed(good, { state: 'partial' })]);
  refused([{ ...good, time: null }]);
  refused([{ ...good, time: { ...good.time, expiresAt: 'never' } }]);
  refused(Array(201).fill(good));
  assert.equal(parseSecurityReports(JSON.stringify(good)).length, 1);
});

test('the passport shows reports and a block, and stays the same without them', async () => {
  const passport = async (name: string, security: SecurityReport[] | null) => makePassport({ provider, repository: REPO, ref: 'v1', skill: name, recipe, security });
  assert.equal((await passport('lead', null)).security, null);
  const good = await passport('lead', [await reportOn('lead')]);
  assert.deepEqual([good.security?.[0].standing, good.decision.state], ['no-blocking-findings', 'needs-review']);
  const unknown = await passport('lead', [await reportOn('other')]);
  assert.match(unknown.decision.reasons.join(' '), /No security report covers lead/);
  assert.equal((await passport('bad', [await reportOn('bad')])).decision.state, 'blocked');
});

test('the commands take a saved report file', async () => {
  const { root } = await project();
  const saved = process.env.DBG_CACHE_DIR;
  process.env.DBG_CACHE_DIR = join(base, 'cli-cache');
  try {
    const file = join(base, 'reports.json');
    const plan = join(base, 'plan.json');
    assert.equal(await main(['security', REPO, '--ref', 'v1', '--skill', 'bad', '--output', file], provider), 3);
    const command = ['plan', REPO, '--ref', 'v1', '--skill', 'bad', '--project', root, '--output', plan];
    assert.equal(await main([...command, '--security', file], provider), 3);
    assert.equal(await main(['apply', plan, '--project', root], provider), 1);
    assert.equal(await main(command, provider), 0);
    assert.equal(await main(['apply', plan, '--project', root], provider), 0);
    assert.equal(await main(['doctor', '--project', root], provider), 0);
    assert.equal(await main(['doctor', '--project', root, '--security', file], provider), 3);
    assert.equal(await main(['doctor', '--project', root, '--security', join(base, 'none')], provider), 1);
    assert.equal(await main(['list', '--project', root, '--security', file], provider), 2);
    assert.equal(await main(['passport', REPO, '--ref', 'v1', '--skill', 'bad', '--security', file], provider), 0);
    assert.equal(await main(['scan', REPO, '--ref', 'v1', '--security', file], provider), 2);
  } finally {
    if (saved === undefined) delete process.env.DBG_CACHE_DIR;
    else process.env.DBG_CACHE_DIR = saved;
  }
});
