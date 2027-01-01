// Makes a `dbg.catalog/v1` snapshot in which everything is invented. It covers
// every state that the website has to explain. `catalog.json` next to this file
// is its output, and a test keeps the two equal:
//
//   node test/fixtures/site/synthetic.ts > test/fixtures/site/catalog.json
//
// Pass a number to get that many skills, for measuring.

import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CATALOG_SCHEMA_VERSION, type Catalog, type CatalogChange, type CatalogPack, type CatalogRevision, type CatalogSecurity, type CatalogSkill, type CatalogSource, type CatalogVersion } from '../../../src/catalog/types.ts';

const hex = (text: string) => createHash('sha256').update(`dbg synthetic ${text}`).digest('hex');
const digest = (text: string) => `sha256:${hex(text)}`;
const commit = (text: string) => hex(`commit ${text}`).slice(0, 40);

interface Draft {
  name: string;
  about: string | null;
  topics: string[];
  needs?: string[];
  mentions?: string[];
  blocked?: string;
  scripts?: string[];
  license?: CatalogSkill['license'];
  versions?: number;
  scan?: 'complete' | 'findings' | 'blocked' | 'partial' | 'failed' | 'unavailable' | 'expired';
  tested?: 'listed' | 'ran';
  review?: 'approved-standalone' | 'rejected';
  removed?: boolean;
  supporting?: string[];
}

interface SourceDraft {
  id: number;
  alias: string;
  tracks: string;
  ref: string;
  refKind: CatalogRevision['refKind'];
  stars: number | null;
  checkedAt: string | null;
  freshness: CatalogSource['freshness'];
  gaps?: string[];
  license: string | null;
  pack?: { name: string; version: string; native: string[]; hooks: string[] };
  skills: Draft[];
}

const SOURCES: SourceDraft[] = [
  {
    id: 900000001, alias: 'dbg-fixture-a/field-kit', tracks: 'releases', ref: 'refs/tags/v2.3.0', refKind: 'tag', stars: 1840, checkedAt: '2026-12-30T06:00:00.000Z', freshness: 'fresh', license: 'MIT',
    pack: { name: 'field-kit', version: '2.3.0', native: ['claude-code', 'codex'], hooks: ['SessionStart'] },
    skills: [
      { name: 'trace-a-failure', about: 'Use when a test or a build fails and the cause is unclear. Reproduce it first, then narrow it down one change at a time.', topics: ['debugging', 'testing'], needs: ['write-a-failing-test', 'check-before-done'], versions: 3, scan: 'complete', tested: 'ran', supporting: ['shared/evidence-log.md'] },
      { name: 'write-a-failing-test', about: 'Write the smallest test that shows the problem before you change any code.', topics: ['testing'], versions: 2, scan: 'complete', tested: 'listed', review: 'approved-standalone' },
      { name: 'check-before-done', about: 'Run the checks again and read their output before you say that the work is finished.', topics: ['testing', 'review'], versions: 1, scan: 'complete' },
      { name: 'plan-the-change', about: 'Turn a request into a short plan with steps that can be checked one by one.', topics: ['planning'], needs: ['check-before-done'], versions: 2, scan: 'expired' },
      { name: 'split-the-work', about: 'Divide independent tasks between subagents and bring the results back together.', topics: ['planning', 'agents'], needs: ['plan-the-change', 'check-before-done', 'review-a-diff', 'trace-a-failure', 'write-a-failing-test'], versions: 1, scan: 'findings' },
      { name: 'review-a-diff', about: 'Read a diff in the order that finds mistakes fastest, and write comments that say what to change.', topics: ['review'], versions: 4, scan: 'findings' },
      { name: 'start-here', about: 'Introduces the whole kit. The native plugin loads it when a session starts.', topics: ['agents'], mentions: ['every skill in this kit'], blocked: 'It is loaded by a SessionStart hook, which DBG never installs. Use the native plugin.', versions: 1 },
      { name: 'visual-notes', about: 'Draw a quick diagram in the browser while you talk through a design.', topics: ['design', 'planning'], scripts: ['scripts/serve.mjs', 'scripts/open.sh'], versions: 2, scan: 'blocked' },
    ],
  },
  {
    id: 900000002, alias: 'dbg-fixture-b/release-desk', tracks: 'branch:main', ref: 'refs/heads/main', refKind: 'branch', stars: 212, checkedAt: '2026-12-30T05:40:00.000Z', freshness: 'fresh', license: 'Apache-2.0',
    pack: { name: 'release-desk', version: '0.9.1', native: ['portable'], hooks: [] },
    skills: [
      { name: 'write-release-notes', about: 'Turn merged pull requests into notes that say what changed for the reader.', topics: ['writing', 'release'], versions: 2, scan: 'complete', review: 'approved-standalone' },
      { name: 'cut-a-release', about: 'Tag, build and check a release, with a way back at each step.', topics: ['release'], mentions: ['write-release-notes', 'verify-artifacts'], scripts: ['scripts/tag.sh'], versions: 3, scan: 'findings' },
      { name: 'changelog-from-commits', about: 'Group commits by what a user would notice.', topics: ['release', 'writing'], versions: 1, license: { status: 'multiple', licenses: ['Apache-2.0', 'MIT'], files: ['LICENSE', 'skills/changelog-from-commits/LICENSE'] } },
      { name: 'rollback-drill', about: 'Practice undoing a release on a copy before you need it.', topics: ['release', 'operations'], versions: 1, scan: 'partial' },
      { name: 'version-policy', about: 'Decide which part of the version number a change needs.', topics: ['release'], versions: 1, removed: true },
    ],
  },
  {
    id: 900000003, alias: 'dbg-fixture-c/query-bench', tracks: 'branch:main', ref: 'refs/heads/main', refKind: 'branch', stars: 57, checkedAt: '2026-12-21T09:12:00.000Z', freshness: 'stale', license: 'MIT', gaps: ['skills/explain-plans/samples was not read: more files than the limit.'],
    skills: [
      { name: 'explain-plans', about: 'Read a PostgreSQL query plan and find the step that costs the most.', topics: ['databases', 'performance'], versions: 2, scan: 'partial' },
      { name: 'index-advice', about: 'Suggest an index only after measuring the query without it.', topics: ['databases', 'performance'], needs: ['explain-plans'], versions: 1, scan: 'failed' },
      { name: 'safe-migrations', about: 'Change a large table without a long lock.', topics: ['databases', 'operations'], versions: 2, license: { status: 'declared-only', licenses: ['MIT'], files: [] } },
      { name: 'seed-data', about: 'Make test data that has the same shape as production data and none of its content.', topics: ['databases', 'testing'], scripts: ['seed.py'], versions: 1, scan: 'unavailable' },
    ],
  },
  {
    id: 900000004, alias: 'dbg-fixture-d/interface-notes', tracks: 'releases', ref: 'refs/tags/2026.12', refKind: 'tag', stars: null, checkedAt: null, freshness: 'unknown', license: null,
    skills: [
      { name: 'keyboard-pass', about: 'Walk through a page with the keyboard only and note every place where focus gets lost.', topics: ['accessibility', 'review'], versions: 1, license: { status: 'none-found', licenses: [], files: [] } },
      { name: 'contrast-check', about: 'Measure text and icon contrast in both themes.', topics: ['accessibility', 'design'], versions: 1, license: { status: 'unrecognized', licenses: [], files: ['LICENSE.txt'] } },
      { name: 'empty-states', about: 'Write what a screen says when there is nothing to show yet.', topics: ['design', 'writing'], versions: 1, license: { status: 'incomplete', licenses: ['MIT'], files: ['LICENSE'] } },
      { name: 'component-inventory', about: null, topics: ['design'], versions: 1, review: 'rejected' },
      { name: 'loading-order', about: 'Decide what a page loads first, and check it with a slow connection.', topics: ['performance', 'design'], versions: 2 },
    ],
  },
];

const OWN_TOPICS = ['debugging', 'testing', 'planning', 'review', 'release', 'writing', 'databases', 'performance', 'design', 'accessibility', 'agents', 'operations'];

function filler(total: number): SourceDraft[] {
  const verbs = ['check', 'write', 'review', 'plan', 'trace', 'measure', 'split', 'move', 'name', 'draw'];
  const things = ['a schema', 'an endpoint', 'the logs', 'a component', 'a migration', 'the cache', 'a worker', 'the budget', 'an alert', 'a policy'];
  const drafts: SourceDraft[] = [];
  for (let made = 0, at = 0; made < total; at += 1) {
    const skills: Draft[] = [];
    for (; skills.length < 20 && made < total; made += 1) {
      const verb = verbs[made % 10];
      const thing = things[Math.floor(made / 10) % 10];
      skills.push({
        name: `${verb}-${thing.split(' ')[1]}-${made}`,
        about: `Made-up skill ${made}. ${verb[0].toUpperCase()}${verb.slice(1)} ${thing} step by step, with a note of what was measured and what is still open.`,
        topics: [OWN_TOPICS[made % 12], OWN_TOPICS[(made * 5 + 3) % 12]].filter((topic, i, all) => all.indexOf(topic) === i),
        ...(made % 4 === 1 ? { mentions: ['another skill'] } : {}),
        ...(made % 3 === 0 ? { scan: 'complete' as const } : {}),
      });
    }
    drafts.push({ id: 910000000 + at, alias: `dbg-fixture-n${at}/made-up`, tracks: 'branch:main', ref: 'refs/heads/main', refKind: 'branch', stars: (at * 37) % 900, checkedAt: '2026-12-30T04:00:00.000Z', freshness: 'fresh', license: ['MIT', 'Apache-2.0', null][at % 3], skills });
  }
  return drafts;
}

const REASONS: Record<string, string> = {
  'write-a-failing-test': 'It is told to write the test with this skill.',
  'check-before-done': 'Its last step runs this skill.',
};

export function syntheticCatalog(size = 0): Catalog {
  const base = SOURCES.reduce((sum, source) => sum + source.skills.length, 0);
  const drafts = [...SOURCES, ...filler(Math.max(0, size - base))];
  const sources: CatalogSource[] = [];
  const skills: CatalogSkill[] = [];
  const packs: CatalogPack[] = [];

  for (const draft of drafts) {
    const id = `github:${draft.id}`;
    const url = `https://github.com/${draft.alias}`;
    const at = (n: number): CatalogRevision => ({
      ref: draft.refKind === 'tag' && n > 0 ? `${draft.ref}-previous-${n}` : draft.ref,
      refKind: draft.refKind,
      commit: commit(`${draft.alias} ${n}`),
      committedAt: `2026-${n > 2 ? '09' : ['12', '11', '10'][n]}-1${draft.id % 10}T10:00:00.000Z`,
      coverage: draft.gaps && n === 0 ? 'partial' : 'complete',
      gaps: n === 0 ? draft.gaps ?? [] : [],
    });
    const revision = at(0);
    const packId = draft.pack ? `${id}:pack:.` : null;
    const skillId = (name: string) => `${id}:skills/${name}`;
    sources.push({ id, alias: draft.alias, url, slug: draft.alias.toLowerCase(), stars: draft.stars, tracks: draft.tracks, revision, checkedAt: draft.checkedAt, freshness: draft.freshness, skills: draft.skills.length, packs: draft.pack ? 1 : 0 });

    for (const item of draft.skills) {
      const path = `skills/${item.name}`;
      const requires = (item.needs ?? []).map((name) => ({ skill: skillId(name), name, reason: REASONS[name] ?? 'A step names this skill.' }));
      const unresolved = (item.mentions ?? []).map((target, i) => ({ target, explanation: 'The text mentions it. Nobody has recorded whether it is required.', at: { path: `${path}/SKILL.md`, line: 14 + i * 9 } }));
      const status = item.blocked ? 'blocked' : unresolved.length > 0 ? 'needs-review' : requires.length > 0 ? 'needs-siblings' : 'standalone';
      const files = [`${path}/SKILL.md`, `${path}/references/examples.md`, ...(item.scripts ?? []).map((name) => `${path}/${name}`)].map((file, i) => ({ path: file, size: 900 + (Number.parseInt(hex(file).slice(0, 4), 16) % 7000), sha256: draft.gaps && i === 1 ? null : hex(`${file} 0`), executable: file.endsWith('.sh') }));
      const versions = Array.from({ length: item.versions ?? 1 }, (_, i): CatalogVersion => {
        const age = (item.versions ?? 1) - 1 - i;
        return {
          digest: digest(`${draft.alias} ${item.name} ${age}`),
          revision: at(age),
          current: age === 0 && !item.removed,
          changes: i === 0 ? null : {
            files: { added: age === 0 ? [`${path}/references/examples.md`] : [], removed: age === 1 ? [`${path}/notes.md`] : [], changed: [`${path}/SKILL.md`] },
            dependencies: { added: age === 0 ? (item.needs ?? []).slice(-1) : [], removed: [] },
            capabilities: { added: age === 0 && item.scripts ? ['Bash'] : [], removed: [] },
            scripts: { added: age === 0 ? (item.scripts ?? []).slice(0, 1).map((name) => `${path}/${name}`) : [], removed: [] },
          },
        };
      });
      const rejected = item.review === 'rejected';
      skills.push({
        id: skillId(item.name), slug: `${draft.alias.toLowerCase()}/${item.name}`, name: item.name, description: item.about, source: id, path, sourceUrl: `${url}/tree/${revision.commit}/${path}`, pack: packId, topics: item.topics, revision,
        versionState: item.removed ? 'removed-upstream' : 'current',
        digest: versions[versions.length - 1].digest,
        closureDigest: unresolved.length > 0 || item.blocked ? null : digest(`${draft.alias} ${item.name} closure`),
        files,
        supportingFiles: (item.supporting ?? []).map((file) => ({ path: file, size: 1412, sha256: hex(file) })),
        dependency: { status, requires, unresolved, blockers: item.blocked ? [{ code: 'native-only', message: item.blocked }] : [], conflicts: [], recipe: requires.length > 0 ? { id: `synthetic/${draft.alias.split('/')[1]}`, reviewedBy: 'a made-up reviewer' } : null },
        license: item.license ?? (draft.license === null ? null : { status: 'consistent', licenses: [draft.license], files: ['LICENSE'] }),
        scripts: (item.scripts ?? []).map((name) => `${path}/${name}`),
        capabilities: { mentioned: item.topics.includes('agents') ? ['Task'] : ['Bash', 'Read'], declared: requires.length > 0 ? ['Read'] : [] },
        hosts: (['claude-code', 'codex'] as const).map((host) => ({
          host,
          evidence: host === 'claude-code' ? item.tested ?? 'untested' : 'untested',
          tested: host === 'claude-code' && item.tested ? { version: '0.0.0-synthetic', os: 'Linux', at: '2026-12-28' } : null,
          nativePlugin: draft.pack?.native.includes(host) ?? false,
        })),
        security: item.scan ? scans(item.scan, path, files.length) : [],
        review: item.review ? { decision: item.review, reviewedBy: 'a made-up reviewer', notes: rejected ? 'The folder holds an index and no instructions.' : 'Read every file. It has instructions only.' } : null,
        attention: [
          ...(item.blocked ? [item.blocked] : []),
          ...unresolved.map((edge) => `It mentions ${edge.target}, and nobody has reviewed whether that is required.`),
          ...(item.removed ? ['The newest version of the source no longer has this skill.'] : []),
          ...(rejected ? ['A reviewer rejected this version.'] : []),
        ],
        versions,
      });
    }

    if (draft.pack && packId) {
      const own = skills.filter((skill) => skill.pack === packId);
      packs.push({
        id: packId, slug: `${draft.alias.toLowerCase()}/${draft.pack.name}`, name: draft.pack.name, version: draft.pack.version, source: id, revision, skills: own.map((skill) => skill.id), nativePlugins: draft.pack.native,
        nativeOnly: { hooks: draft.pack.hooks, mcpServers: draft.pack.hooks.length > 0, commands: false, agents: draft.pack.hooks.length > 0 },
        dependencyCounts: Object.fromEntries((['standalone', 'needs-siblings', 'needs-review', 'blocked'] as const).map((status) => [status, own.filter((skill) => skill.dependency.status === status).length])) as CatalogPack['dependencyCounts'],
        relations: [
          ...own.flatMap((skill) => skill.dependency.requires.map((edge) => ({ from: skill.id, to: edge.skill, relation: 'requires' as const, basis: 'recipe' as const }))),
          ...(draft.pack.name === 'field-kit' ? [{ from: skillId('review-a-diff'), to: skillId('trace-a-failure'), relation: 'recommends' as const, basis: 'recipe' as const }, { from: skillId('start-here'), to: skillId('visual-notes'), relation: 'conflicts' as const, basis: 'observed' as const }] : []),
        ],
      });
    }
  }

  const bySlug = (a: { slug: string }, b: { slug: string }) => (a.slug < b.slug ? -1 : 1);
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    data: 'synthetic',
    checked: { oldest: '2026-12-21T09:12:00.000Z', newest: '2026-12-30T06:00:00.000Z' },
    counts: {
      sources: sources.length, skills: skills.length, packs: packs.length,
      completeScans: skills.filter((skill) => skill.revision.coverage === 'complete').length,
      securityComplete: skills.filter((skill) => skill.security.some((report) => report.provider === 'skillspector' && report.state === 'complete')).length,
      builtinComplete: skills.filter((skill) => skill.security.some((report) => report.provider === 'dbg-static' && report.state === 'complete')).length,
      reviewed: skills.filter((skill) => skill.review).length,
    },
    sources: sources.sort(bySlug),
    skills: skills.sort(bySlug),
    packs: packs.sort(bySlug),
    changes: changes(),
  };
}

function scans(kind: NonNullable<Draft['scan']>, path: string, files: number): CatalogSecurity[] {
  const none = { critical: 0, high: 0, medium: 0, low: 0, info: 0, unknown: 0 };
  const own = (part: Partial<CatalogSecurity>): CatalogSecurity => ({
    provider: 'dbg-static', providerVersion: '1', state: 'complete', decision: 'no-blocking-findings', reasons: [], counts: none, findings: [], suppressed: 0, files: { analyzed: files, total: files }, advisories: 'not-checked', analyzedAt: '2026-12-30T06:10:00.000Z', expiresAt: '2027-01-29T06:10:00.000Z', ...part,
  });
  const other = (part: Partial<CatalogSecurity>) => own({ provider: 'skillspector', providerVersion: '0.0.0-synthetic', ...part });
  if (kind === 'complete') return [own({})];
  if (kind === 'expired') return [own({ analyzedAt: '2026-11-20T08:00:00.000Z', expiresAt: '2026-12-20T08:00:00.000Z' })];
  if (kind === 'partial') return [own({ state: 'partial', decision: 'needs-review', reasons: ['1 of the files was not read as text.'], files: { analyzed: files - 1, total: files } })];
  if (kind === 'failed') return [own({ state: 'failed', decision: 'needs-review', reasons: ['The scanner stopped before it wrote a result.'], files: { analyzed: null, total: files } })];
  if (kind === 'unavailable') return [own({}), other({ state: 'unavailable', providerVersion: null, decision: 'needs-review', reasons: ['SkillSpector was not installed.'], files: { analyzed: null, total: files } })];
  if (kind === 'findings') return [own({ decision: 'needs-review', reasons: ['1 finding of medium severity.'], counts: { ...none, medium: 1, info: 1 }, suppressed: 1, findings: [{ rule: 'network-command', category: 'network', severity: 'medium', path: `${path}/SKILL.md`, line: 41, message: 'A command that contacts another computer.' }, { rule: 'hidden-comment', category: 'hidden text', severity: 'info', path: `${path}/SKILL.md`, line: 3, message: 'An HTML comment that a rendered page would hide.' }] })];
  return [
    own({ decision: 'blocked', reasons: ['1 critical finding.'], counts: { ...none, critical: 1 }, findings: [{ rule: 'downloads-and-runs', category: 'execution', severity: 'critical', path: `${path}/scripts/open.sh`, line: 7, message: 'A command that downloads code and runs it at once.' }] }),
    other({ state: 'partial', decision: 'needs-review', reasons: ['The advisory snapshot was missing.'], counts: { ...none, high: 1, unknown: 1 }, files: { analyzed: files, total: files }, findings: [{ rule: 'synthetic-rule-1', category: null, severity: 'high', path: `${path}/scripts/serve.mjs`, line: 12, message: 'Listens on a network address.' }, { rule: 'synthetic-rule-2', category: null, severity: 'unknown', path: null, line: null, message: 'A severity that this version does not recognize.' }] }),
  ];
}

function changes(): CatalogChange[] {
  const a = 'github:900000001';
  const b = 'github:900000002';
  const c = 'github:900000003';
  const d = 'github:900000004';
  const list: Array<[CatalogChange['type'], string, string[], string | null, string]> = [
    ['source-added', a, [], '2026-12-02T08:00:00.000Z', 'dbg-fixture-a/field-kit was added with 8 skills.'],
    ['source-added', b, [], '2026-12-04T08:00:00.000Z', 'dbg-fixture-b/release-desk was added with 5 skills.'],
    ['source-added', c, [], '2026-12-05T08:00:00.000Z', 'dbg-fixture-c/query-bench was added with 4 skills.'],
    ['source-added', d, [], null, 'dbg-fixture-d/interface-notes was added with 5 skills.'],
    ['skill-added', a, ['visual-notes'], '2026-12-11T10:30:00.000Z', 'visual-notes appeared in dbg-fixture-a/field-kit.'],
    ['reviewed', b, ['write-release-notes'], '2026-12-14T15:00:00.000Z', 'A review of write-release-notes was recorded.'],
    ['skill-removed', b, ['version-policy'], '2026-12-16T11:00:00.000Z', 'version-policy is gone from the newest version of dbg-fixture-b/release-desk.'],
    ['held', c, ['explain-plans'], '2026-12-21T09:12:00.000Z', 'A new version of dbg-fixture-c/query-bench was held back, because it was read only partly.'],
    ['version-changed', b, ['cut-a-release', 'write-release-notes'], '2026-12-27T05:40:00.000Z', '2 skills of dbg-fixture-b/release-desk have a new version.'],
    ['version-changed', a, ['trace-a-failure', 'review-a-diff', 'plan-the-change', 'write-a-failing-test'], '2026-12-30T06:00:00.000Z', '4 skills of dbg-fixture-a/field-kit have a new version.'],
    ['reviewed', a, ['write-a-failing-test'], '2026-12-30T06:20:00.000Z', 'A review of write-a-failing-test was recorded.'],
  ];
  const alias = new Map(SOURCES.map((source) => [`github:${source.id}`, source.alias]));
  return list.map(([type, source, names, at, message], i): CatalogChange => ({ seq: (i + 1) * 3, type, source, skills: names.map((name) => `${source}:skills/${name}`), commit: type === 'reviewed' ? null : commit(`${alias.get(source)} 0`), at, message })).reverse();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.stdout.write(`${JSON.stringify(syntheticCatalog(Number(process.argv[2] ?? 0)), null, 2)}\n`);
