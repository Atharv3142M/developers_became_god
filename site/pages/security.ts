// Security overview and the compare page.

import type { CatalogSecurity } from '../../src/catalog/types.ts';
import { html, sitePath, type Markup } from '../client/html.js';
import type { CatalogSkill } from '../../src/catalog/types.ts';
import { count, NEEDS, PROVIDER_STATE, PROVIDERS, SCAN, SEVERITIES, type ScanKey } from '../client/words.js';
import { distinctIn, scanKey } from '../model.ts';
import { command, crumbs, day, REPO, skillLink, sourceLink, sourceOf, table, type Page, type Site } from '../ui.ts';
import { feed } from './catalog.ts';
import { OVERALL, overallOf } from '../client/status.js';

export function security(site: Site): Page {
  const {
    model: { catalog },
    base,
  } = site;
  const keys = new Map(catalog.skills.map((skill) => [skill.id, scanKey(skill, catalog)]));
  const states = (Object.keys(SCAN) as ScanKey[])
    .map((key) => [key, [...keys.values()].filter((value) => value === key).length] as const)
    .filter(([, n]) => n > 0);
  const reports = catalog.skills.flatMap((skill) => skill.security.map((report) => ({ skill, report })));
  const flagged = catalog.skills.filter((skill) => ['blocked', 'needs-review'].includes(keys.get(skill.id) as string));
  const relevant = catalog.changes
    .filter((change) => ['held', 'withdrawn', 'reviewed'].includes(change.type))
    .slice(0, 10);
  const providers = Object.keys(PROVIDERS) as Array<CatalogSecurity['provider']>;
  return {
    path: 'security/',
    section: 'security',
    title: 'Security',
    description:
      'What security scans of the listed skills cover, what they found, what they miss, and how to report a problem.',
    body: html`<div class="wide">
<h1>Security</h1>
${summary(site, keys, reports)}
<p class="lead">A skill is text that tells an agent what to do, and sometimes scripts for it to run. No scan can prove one safe. This page shows which checks ran, what they found and what they can’t see.</p>
<p class="hint">These results are newer than DBG 1.0.0, whose release notes keep their published limits. “Complete” means that a scan finished. It never means that a skill is safe.</p>
<section id="scan-results"><h2>Scan results in this snapshot</h2>
${
  reports.length === 0
    ? html`<p class="note">No security scan is recorded for any of the ${count(catalog.skills.length, 'skill')} yet. Read a skill before you use it.</p>`
    : html`${table(
        ['State', 'Listings', 'Distinct skills', 'What it means'],
        [
          ...states.map(([key, n]) => [
            html`<a href="${sitePath(base, 'explore')}?scan=${key}">${SCAN[key].label}</a>`,
            n,
            distinctIn(
              site.model,
              catalog.skills.filter((skill) => keys.get(skill.id) === key),
            ).length,
            SCAN[key].why,
          ]),
          [
            'Total',
            catalog.skills.length,
            distinctIn(site.model, catalog.skills).length,
            'Every listing is in exactly one state above.',
          ],
        ],
        'Scan states, counted per listing and per distinct skill. The states add up to the total.',
      )}
<details><summary>Results by scanner</summary>
${table(
  [
    'Scanner',
    ...Object.values(PROVIDER_STATE).map((state) => state.label),
    ...SEVERITIES.map((severity) => `${severity[0].toUpperCase()}${severity.slice(1)}`),
  ],
  providers.map((provider) => {
    const own = reports.filter((item) => item.report.provider === provider).map((item) => item.report);
    return [
      PROVIDERS[provider],
      ...Object.keys(PROVIDER_STATE).map((state) => own.filter((report) => report.state === state).length),
      ...SEVERITIES.map((severity) => own.reduce((sum, report) => sum + report.counts[severity], 0)),
    ];
  }),
  'Reports and findings by scanner',
)}</details>`
}
${
  flagged.length > 0
    ? html`<h3>Skills with something to look at</h3><p class="quiet">${flagged.length > LIST_LIMIT ? `Showing ${LIST_LIMIT} of ${flagged.length}. ` : ''}The scan results of each skill are on its page.</p>${table(
        ['Skill', 'Source', 'State'],
        flagged
          .slice(0, LIST_LIMIT)
          .map((skill) => [
            html`${skillLink(site, skill.id, skill.name)}`,
            sourceLink(site, sourceOf(site, skill)),
            SCAN[keys.get(skill.id) as ScanKey].label,
          ]),
        'Skills with something to look at',
      )}${flagged.length > LIST_LIMIT ? html`<p><a href="${sitePath(site.base, 'security', 'flagged')}">See all ${flagged.length} on their own page</a>.</p>` : ''}`
    : ''
}
</section>
<section><h2>Review, freshness and dependency risks</h2>
${table(
  ['Evidence', 'Skills', 'What it means'],
  [
    [
      'Reviewed and approved alone',
      catalog.skills.filter((skill) => skill.review?.decision === 'approved-standalone').length,
      'A person looked at exactly these bytes and recorded that the skill can be used alone.',
    ],
    [
      'Reviewed and rejected',
      catalog.skills.filter((skill) => skill.review?.decision === 'rejected').length,
      'A person looked at exactly these bytes and rejected the skill.',
    ],
    [
      'Not reviewed',
      catalog.skills.filter((skill) => skill.review === null).length,
      'No person has recorded a review of this version. That is not a finding.',
    ],
    [
      'Removed upstream',
      catalog.skills.filter((skill) => skill.versionState === 'removed-upstream').length,
      'The newest complete read of the source no longer has this skill.',
    ],
    [
      'From a source that is overdue for a check',
      catalog.skills.filter(
        (skill) => catalog.sources.find((source) => source.id === skill.source)?.freshness === 'stale',
      ).length,
      'Newer versions may exist that DBG has not read.',
    ],
  ],
  'Review, freshness and removal',
)}
<div class="sec-risk">${dependencyRisks(site)}</div>
</section>
<section><h2>Methodology</h2><details><summary>How the two scanners work</summary>
<h3>DBG static checks</h3>
<p>They read each text file and point at lines worth a look, such as a command that downloads code and runs it, or characters that a page would hide. They run on your computer, and the only thing they contact is GitHub, to read the files. Someone who tries can avoid them. Run them on any public skill:</p>
${command('dbg-skills passport obra/superpowers --ref v7.1.0 --skill systematic-debugging', 'Copy command')}
<h3>NVIDIA SkillSpector</h3>
<p>An open source scanner that NVIDIA publishes. DBG can use it as a second opinion once support for it is finished. No SkillSpector results are published yet. NVIDIA doesn’t endorse DBG, and a SkillSpector result is not a DBG approval.</p>
</details></section>
<section><h2>What a result does not tell you</h2>
<ul class="prose-list">
<li>A complete scan without findings is not proof that a skill is safe.</li>
<li>No scanner runs the skill, so nobody sees what it does in practice.</li>
<li>“Not scanned” means exactly that. It’s neither good nor bad.</li>
<li>A result belongs to one version. A new version starts without one.</li>
</ul></section>
<section><h2>Updates, reviews and withdrawals</h2>${feed(site, relevant)}</section>
<section id="report"><h2>Report a problem</h2>
<p><strong>A vulnerability in DBG</strong>: <a href="${REPO}/security/advisories/new" rel="noreferrer">report it privately on GitHub</a>. Only the maintainer can read it. Don’t open a public issue.</p>
<p><strong>A vulnerability in a listed skill</strong>: tell its publisher first, through the security page of their repository. If the catalog should stop listing it, use the private route above as well.</p>
<p>How DBG protects itself, and what is left open, is in the <a href="${REPO}/blob/main/docs/threat-model.md">threat model</a>.</p></section>
</div>`,
  };
}

/** Longest list shown on this page. Long lists are cut, with the count, so the page stays readable. */
const LIST_LIMIT = 25;

/** Skills whose dependencies stop a plan, with what is unresolved. A dependency risk is not a finding of harm. */
function dependencyRisks(site: Site): Markup {
  const risky = site.model.catalog.skills.filter(
    (skill) => skill.dependency.status === 'blocked' || skill.dependency.status === 'needs-review',
  );
  if (risky.length === 0)
    return html`<p class="quiet">No skill in this snapshot has an unanswered dependency question.</p>`;
  const shown = risky.slice(0, LIST_LIMIT);
  return html`<h3 id="dependency-risks">Dependency risks</h3><p class="quiet">${shown.length < risky.length ? `Showing ${shown.length} of ${risky.length}. ` : ''}Each skill page lists its own mentions.</p>${risky.length > shown.length ? html`<p><a href="${sitePath(site.base, 'security', 'dependency-risks')}">See all ${risky.length} on their own page</a>.</p>` : ''}${table(
    ['Skill', 'State', 'Reason', 'Blockers'],
    shown.map((skill) => [
      skillLink(site, skill.id, skill.name),
      OVERALL[
        overallOf({
          blocked: skill.dependency.status === 'blocked',
          needsReview: skill.dependency.unresolved.length > 0,
        })
      ].label,
      skill.dependency.unresolved.length > 0
        ? `${NEEDS['needs-review'].label} (${skill.dependency.unresolved.length})`
        : NEEDS[skill.dependency.status].label,
      skill.dependency.blockers.length === 0
        ? 'None recorded'
        : skill.dependency.blockers.map((blocker) => blocker.message).join(' '),
    ]),
    'Skills with dependency risks',
  )}`;
}

/** What the public security file says, checked against the page. A field it lacks is unavailable, never zero. */
function securityFileLine(site: Site): string {
  const {
    evidence,
    model: { catalog },
  } = site;
  if (!evidence) return 'Security file: not supplied to this build.';
  const snapshot =
    evidence.snapshot === null
      ? 'snapshot unavailable'
      : evidence.snapshot === site.snapshot
        ? 'snapshot matches'
        : 'snapshot differs';
  const coverage =
    evidence.coverage === null
      ? 'coverage unavailable'
      : evidence.coverage.listings === catalog.counts.skills &&
          evidence.coverage.securityComplete.listings === catalog.counts.securityComplete &&
          evidence.coverage.builtinComplete.listings === catalog.counts.builtinComplete
        ? 'coverage matches the page'
        : 'coverage differs from the page';
  const generated =
    evidence.generatedAt === null ? 'generated time unavailable' : `generated ${evidence.generatedAt.slice(0, 10)}`;
  const scanner =
    evidence.scanner === null
      ? 'scanner versions unavailable'
      : `scanners ${Object.entries(evidence.scanner)
          .map(([name, version]) => `${name} ${version}`)
          .join(', ')}`;
  const changes =
    evidence.changes === null
      ? 'changes since the last refresh unavailable'
      : 'changes since the last refresh supplied';
  return `Security file: ${snapshot}; ${coverage}; ${generated}; ${scanner}; ${changes}.`;
}

/** The v2 run details. A v1 file has none, and each number the file leaves out reads unavailable, never zero. */
function runLine(site: Site): string {
  const { evidence } = site;
  if (!evidence || evidence.run === null) return 'Scan run: unavailable in this security file.';
  const run = evidence.run;
  const number = (value: number | null, label: string) =>
    value === null ? `${label} unavailable` : `${value} ${label}`;
  const providers =
    evidence.providers === null
      ? 'provider versions unavailable'
      : `providers ${evidence.providers.map((p) => `${p.name} ${p.version}`).join(', ')}`;
  return [
    `Scan run: ${number(run.listings, 'listings')}, ${number(run.scanned, 'scanned')}, ${number(run.reused, 'reused')}`,
    `${number(run.timedOut, 'timed out')}, ${number(run.blocked, 'blocked')}, ${number(run.notRun, 'not run')}`,
    `${number(run.outOfDate, 'out of date')}, ${number(run.newFindings, 'new findings')}; ${providers}.`,
  ].join('; ');
}

function latestScan(reports: Array<{ report: CatalogSecurity }>): string | null {
  const times = reports
    .map((item) => item.report.analyzedAt)
    .filter((time): time is string => typeof time === 'string');
  return times.length === 0 ? null : (times.sort().at(-1) as string);
}

function versionsOf(reports: Array<{ report: CatalogSecurity }>, provider: string): string {
  const versions = [
    ...new Set(
      reports
        .filter((item) => item.report.provider === provider)
        .map((item) => item.report.providerVersion ?? 'not recorded'),
    ),
  ];
  return versions.length === 0 ? 'none recorded' : versions.join(', ');
}

/** The main numbers, each one linking to the skills behind it. Counts come from the snapshot only. */
function summary(
  site: Site,
  keys: Map<string, ScanKey>,
  reports: Array<{ skill: CatalogSkill; report: CatalogSecurity }>,
): Markup {
  const {
    model: { catalog },
  } = site;
  const tally = (key: ScanKey) => [...keys.values()].filter((value) => value === key).length;
  const distinct = (key: ScanKey) =>
    distinctIn(
      site.model,
      catalog.skills.filter((skill) => keys.get(skill.id) === key),
    ).length;
  const risks = catalog.skills.filter(
    (skill) => skill.dependency.status === 'blocked' || skill.dependency.status === 'needs-review',
  ).length;
  const bySeverity = SEVERITIES.map(
    (severity) => [severity, reports.reduce((sum, item) => sum + item.report.counts[severity], 0)] as const,
  );
  const cell = (href: string, value: number | string, label: string) =>
    html`<a class="sec-cell" href="${href}"><strong>${typeof value === 'number' ? value.toLocaleString('en-US') : value}</strong><span>${label}</span></a>`;
  const of = (n: number) => `${n.toLocaleString('en-US')} of ${catalog.skills.length.toLocaleString('en-US')}`;
  return html`<section class="sec-summary" aria-label="Summary of scans">
<div class="sec-cells">
${cell('#scan-results', of(catalog.counts.securityComplete), 'listings with a complete SkillSpector scan')}
${cell('#scan-results', of(catalog.counts.builtinComplete), 'listings with complete built-in checks')}
${cell(`${sitePath(site.base, 'explore')}?scan=complete`, tally('complete'), `listings with a finished scan and nothing blocking (${distinct('complete')} distinct skills)`)}
${cell(sitePath(site.base, 'security', 'flagged'), tally('needs-review') + tally('blocked'), `listings with findings to review or blocked (${distinct('needs-review') + distinct('blocked')} distinct skills)`)}
${cell(`${sitePath(site.base, 'explore')}?scan=none`, tally('none'), `listings not scanned (${distinct('none')} distinct skills)`)}
${cell(`${sitePath(site.base, 'explore')}?scan=builtin`, tally('builtin'), `listings with only the built-in checks finished (${distinct('builtin')} distinct skills)`)}
${cell(`${sitePath(site.base, 'explore')}?scan=partial`, tally('partial'), `listings partly scanned (${distinct('partial')} distinct skills)`)}
${cell(`${sitePath(site.base, 'explore')}?scan=failed`, tally('failed'), `listings with no scan result (${distinct('failed')} distinct skills)`)}
<p class="quiet">The scan cells above add up to all ${catalog.skills.length.toLocaleString('en-US')} listings. The two “of” cells are separate checks and overlap with them.</p>
${cell('#dependency-risks', risks, 'listings whose dependencies stop a plan')}
</div>
<p class="quiet">Latest scan: ${latestScan(reports) ? day(latestScan(reports)) : 'none recorded'}. Scanners: SkillSpector ${versionsOf(reports, 'skillspector')}; DBG static checks ${versionsOf(reports, 'dbg-static')}. Catalog snapshot <code>${site.snapshot.slice(0, 12)}</code>.</p>
<p class="quiet">${securityFileLine(site)}</p>
<p class="quiet">${runLine(site)}</p>
<p class="quiet">Findings by severity, across all reports: ${bySeverity.map(([severity, n], i) => html`${i > 0 ? ', ' : ''}${n.toLocaleString('en-US')} ${severity}`)}. A clean result is not a claim of safety.</p>
</section>`;
}

/** Full lists, one page each, rendered as plain HTML so that they work without JavaScript. */
export function securityLists(site: Site): Page[] {
  const {
    model: { catalog },
    base,
  } = site;
  const keys = new Map(catalog.skills.map((skill) => [skill.id, scanKey(skill, catalog)]));
  const flagged = catalog.skills.filter((skill) => ['blocked', 'needs-review'].includes(keys.get(skill.id) as string));
  const risky = catalog.skills.filter(
    (skill) => skill.dependency.status === 'blocked' || skill.dependency.status === 'needs-review',
  );
  const back = crumbs([[sitePath(base, 'security'), 'Security']], 'Full list');
  const scanned = catalog.skills.filter((skill) => skill.security.length > 0).length;
  return [
    {
      path: 'security/flagged/',
      section: 'security',
      title: 'Skills with findings to review or blocked',
      description: `All ${flagged.length} skills in this snapshot whose security scan is blocked or needs review.`,
      body: html`<div class="wide">${back}
<h1>Skills with findings to review or blocked</h1>
<p class="lead">${count(flagged.length, 'skill')} in this snapshot. A blocked or review state is a reason to read the scan, not a verdict on the skill.</p>
${
  flagged.length === 0
    ? html`<p class="quiet">${scanned === 0 ? `No skill has a security scan yet: 0 of ${catalog.skills.length} skills have been scanned. That is not a clean result, and it is why no skill is listed here.` : `None of the ${scanned} scanned skills is blocked or needs review.`}</p>`
    : table(
        ['Skill', 'Source', 'State'],
        flagged.map((skill) => [
          html`${skillLink(site, skill.id, skill.name)}`,
          sourceLink(site, sourceOf(site, skill)),
          SCAN[keys.get(skill.id) as ScanKey].label,
        ]),
        'Skills with findings to review or blocked',
      )
}
</div>`,
    },
    {
      path: 'security/dependency-risks/',
      section: 'security',
      title: 'Skills with dependency risks',
      description: `All ${risky.length} skills in this snapshot whose dependency question is unanswered.`,
      body: html`<div class="wide">${back}
<h1>Skills with dependency risks</h1>
<p class="lead">${count(risky.length, 'skill')} in this snapshot ${risky.length === 1 ? 'has' : 'have'} a mention or blocker that nobody has answered. Each skill page lists its own mentions.</p>
${
  risky.length === 0
    ? html`<p class="quiet">No skill in this snapshot has an unanswered dependency question.</p>`
    : table(
        ['Skill', 'State', 'Reason', 'Blockers'],
        risky.map((skill) => [
          skillLink(site, skill.id, skill.name),
          OVERALL[
            overallOf({
              blocked: skill.dependency.status === 'blocked',
              needsReview: skill.dependency.unresolved.length > 0,
            })
          ].label,
          skill.dependency.unresolved.length > 0
            ? `${NEEDS['needs-review'].label} (${skill.dependency.unresolved.length})`
            : NEEDS[skill.dependency.status].label,
          skill.dependency.blockers.length === 0
            ? 'None recorded'
            : skill.dependency.blockers.map((blocker) => blocker.message).join(' '),
        ]),
        'Skills with dependency risks',
      )
}
</div>`,
    },
  ];
}

export function compare(site: Site): Page {
  const {
    model: { catalog },
    base,
  } = site;
  const [first, second] = [
    catalog.skills.find((skill) => skill.name === 'test-driven-development'),
    [...catalog.skills].reverse().find((skill) => skill.name === 'test-driven-development'),
  ];
  const example = first && second && first !== second ? new URLSearchParams({ a: first.slug, b: second.slug }) : null;
  return {
    path: 'compare/',
    section: 'compare',
    title: 'Compare two skills',
    description: 'Put two coding-agent skills side by side: dependencies, license evidence, scans, hosts and files.',
    scripts: ['compare.js'],
    body: html`<div class="wide" data-compare>
<h1>Compare two skills</h1>
<p class="lead">See facts side by side. There is no score, because nothing here measures how well a skill works. To see what changed between versions of one skill, open its page.</p>
<noscript><p class="note">Comparing needs JavaScript. The same facts are on the page of each <a href="${sitePath(base, 'explore')}">skill</a>.</p></noscript>
<div class="compare-band">
<form class="compare-form js-only" method="get" action="${sitePath(base, 'compare')}">
<div><label for="a">First skill</label><input id="a" name="a" list="skills" autocomplete="off" spellcheck="false" placeholder="owner/repository/skill" required></div>
<div><label for="b">Second skill</label><input id="b" name="b" list="skills" autocomplete="off" spellcheck="false" placeholder="owner/repository/skill" required></div>
<datalist id="skills"></datalist>
<button type="submit">Compare</button>
</form>
${example ? html`<p class="js-only" data-example><a href="${sitePath(base, 'compare')}?${example}">Try it with two skills that share a name</a></p>` : ''}
<div data-result aria-live="polite"></div>
</div>
</div>`,
  };
}
