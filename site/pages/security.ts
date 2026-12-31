// Security overview and the compare page.

import type { CatalogSecurity } from '../../src/catalog/types.ts';
import { html, sitePath } from '../client/html.js';
import { count, PROVIDER_STATE, PROVIDERS, SCAN, SEVERITIES, type ScanKey } from '../client/words.js';
import { scanKey } from '../model.ts';
import { command, REPO, skillLink, sourceLink, sourceOf, table, type Page, type Site } from '../ui.ts';
import { feed } from './catalog.ts';

export function security(site: Site): Page {
  const { model: { catalog }, base } = site;
  const keys = new Map(catalog.skills.map((skill) => [skill.id, scanKey(skill, catalog)]));
  const states = (Object.keys(SCAN) as ScanKey[]).map((key) => [key, [...keys.values()].filter((value) => value === key).length] as const).filter(([, n]) => n > 0);
  const reports = catalog.skills.flatMap((skill) => skill.security.map((report) => ({ skill, report })));
  const flagged = catalog.skills.filter((skill) => ['blocked', 'needs-review'].includes(keys.get(skill.id) as string));
  const relevant = catalog.changes.filter((change) => ['held', 'withdrawn', 'reviewed'].includes(change.type)).slice(0, 10);
  const providers = Object.keys(PROVIDERS) as Array<CatalogSecurity['provider']>;
  return {
    path: 'security/', section: 'security', title: 'Security',
    description: 'What security scans of the listed skills cover, what they found, what they miss, and how to report a problem.',
    body: html`<div class="wide">
<h1>Security</h1>
<p class="lead">A skill is text that tells an agent what to do, and sometimes scripts for it to run. No scan can prove one safe. This page shows which checks ran, what they found and what they can’t see.</p>
<section><h2>Scan results in this snapshot</h2>
${reports.length === 0 ? html`<p class="note">No security scan is recorded for any of the ${count(catalog.skills.length, 'skill')} yet. Read a skill before you use it.</p>` : html`${table(['State', 'Skills', 'What it means'], states.map(([key, n]) => [html`<a href="${sitePath(base, 'explore')}?scan=${key}">${SCAN[key].label}</a>`, n, SCAN[key].why]), 'Scan states')}
<h3>By scanner</h3>
${table(['Scanner', ...Object.values(PROVIDER_STATE).map((state) => state.label), ...SEVERITIES.map((severity) => `${severity[0].toUpperCase()}${severity.slice(1)}`)], providers.map((provider) => {
      const own = reports.filter((item) => item.report.provider === provider).map((item) => item.report);
      return [PROVIDERS[provider], ...Object.keys(PROVIDER_STATE).map((state) => own.filter((report) => report.state === state).length), ...SEVERITIES.map((severity) => own.reduce((sum, report) => sum + report.counts[severity], 0))];
    }), 'Reports and findings by scanner')}`}
${flagged.length > 0 ? html`<h3>Skills with something to look at</h3>${table(['Skill', 'Source', 'State'], flagged.map((skill) => [html`${skillLink(site, skill.id, skill.name)}`, sourceLink(site, sourceOf(site, skill)), SCAN[keys.get(skill.id) as ScanKey].label]), 'Skills with something to look at')}` : ''}
</section>
<section><h2>The two scanners</h2>
<h3>DBG static checks</h3>
<p>They read each text file and point at lines worth a look, such as a command that downloads code and runs it, or characters that a page would hide. They run on your computer, and the only thing they contact is GitHub, to read the files. Someone who tries can avoid them. Run them on any public skill:</p>
${command('dbg-skills passport obra/superpowers --ref v7.1.0 --skill systematic-debugging', 'Copy command')}
<h3>NVIDIA SkillSpector</h3>
<p>An open source scanner that NVIDIA publishes. DBG can use it as a second opinion once support for it is finished. NVIDIA doesn’t endorse DBG, and a SkillSpector result is not a DBG approval.</p>
</section>
<section><h2>What a result does not tell you</h2>
<ul class="prose-list">
<li>A complete scan without findings is not proof that a skill is safe.</li>
<li>No scanner runs the skill, so nobody sees what it does in practice.</li>
<li>“No scan recorded” means exactly that. It’s neither good nor bad.</li>
<li>A result belongs to one version. A new version starts without one.</li>
<li>Nobody checks who is behind a publisher’s GitHub account.</li>
</ul></section>
<section><h2>Held updates, reviews and withdrawals</h2>${feed(site, relevant)}</section>
<section id="report"><h2>Report a problem</h2>
<p><strong>A vulnerability in DBG</strong>: <a href="${REPO}/security/advisories/new" rel="noreferrer">report it privately on GitHub</a>. Only the maintainer can read it. Don’t open a public issue.</p>
<p><strong>A vulnerability in a listed skill</strong>: tell its publisher first, through the security page of their repository. If the catalog should stop listing it, use the private route above as well.</p>
<p>How DBG protects itself, and what is left open, is in the <a href="${REPO}/blob/main/docs/threat-model.md">threat model</a>.</p></section>
</div>`,
  };
}

export function compare(site: Site): Page {
  const { model: { catalog }, base } = site;
  const [first, second] = [catalog.skills.find((skill) => skill.name === 'test-driven-development'), [...catalog.skills].reverse().find((skill) => skill.name === 'test-driven-development')];
  const example = first && second && first !== second ? new URLSearchParams({ a: first.slug, b: second.slug }) : null;
  return {
    path: 'compare/', section: 'compare', title: 'Compare two skills',
    description: 'Put two coding-agent skills side by side: dependencies, license evidence, scans, hosts and files.',
    scripts: ['compare.js'],
    body: html`<div class="wide" data-compare>
<h1>Compare two skills</h1>
<p class="lead">See facts side by side. There is no score, because nothing here measures how well a skill works. To see what changed between versions of one skill, open its page.</p>
<noscript><p class="note">Comparing needs JavaScript. The same facts are on the page of each <a href="${sitePath(base, 'explore')}">skill</a>.</p></noscript>
<form class="compare-form js-only" method="get" action="${sitePath(base, 'compare')}">
<div><label for="a">First skill</label><input id="a" name="a" list="skills" autocomplete="off" spellcheck="false" placeholder="owner/repository/skill" required></div>
<div><label for="b">Second skill</label><input id="b" name="b" list="skills" autocomplete="off" spellcheck="false" placeholder="owner/repository/skill" required></div>
<datalist id="skills"></datalist>
<button type="submit">Compare</button>
</form>
${example ? html`<p class="js-only" data-example><a href="${sitePath(base, 'compare')}?${example}">Try it with two skills that share a name</a></p>` : ''}
<div data-result aria-live="polite"></div>
</div>`,
  };
}
