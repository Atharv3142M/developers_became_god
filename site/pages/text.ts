// Pages that explain things. They describe what works today.

import { html, sitePath, type Markup, type Renderable } from '../client/html.js';
import { HOSTS } from '../client/words.js';
import { code, command, REPO, table, type Page, type Site } from '../ui.ts';

const doc = (file: string, label: string): Markup => html`<a href="${REPO}/blob/main/${file}">${label}</a>`;

/** The side navigation of every docs page. The first entry is the docs index. */
export const DOCS: Array<[path: string, label: string]> = [['docs', 'Overview'], ['docs/get-started', 'Get started'], ['docs/cli', 'Commands'], ['docs/api', 'Read API'], ['docs/mcp', 'MCP server'], ['docs/faq', 'Questions']];

function docs(site: Site, path: string, title: string, description: string, body: Renderable): Page {
  return {
    path: `${path}/`, section: 'docs', title, description,
    body: html`<div class="wide docs"><nav class="docs-nav" aria-label="Documentation"><ul>${DOCS.map(([to, label]) => html`<li><a href="${sitePath(site.base, to)}"${to === path ? html` aria-current="page"` : ''}>${label}</a></li>`)}</ul></nav>
<article class="prose"><h1>${title}</h1>${body}</article></div>`,
  };
}

function plain(path: string, title: string, description: string, body: Renderable, hidden = false): Page {
  return { path: `${path}/`, title, description, hidden, body: html`<div class="wide"><article class="prose"><h1>${title}</h1>${body}</article></div>` };
}

/** Name, what it does. A test compares the names with the program's own help. */
export const COMMANDS: Array<[group: string, items: Array<[command: string, about: string]>]> = [
  ['Look at a public skill', [
    ['scan', 'Reads a repository at one commit and prints what it holds as JSON.'],
    ['passport', 'Shows everything known about one skill, and what nobody has checked.'],
    ['license', 'Lists the license evidence for each skill.'],
    ['diff', 'Shows what changed in a skill, and in what it needs, between two versions. Installs nothing.'],
    ['explain', 'Shows what a skill needs from its pack and why, and whether it can be installed alone.'],
    ['security', 'Analyzes one skill and everything it needs. Changes nothing.'],
  ]],
  ['Change a project', [
    ['init', 'Writes the settings file. Choose the agents with --host.'],
    ['plan', 'Works out an install, update or removal, and changes nothing.'],
    ['impact', 'Shows what a saved plan changes about each skill.'],
    ['apply', 'Carries out exactly that plan, or nothing.'],
    ['revert', 'Undoes the last change made on this computer.'],
    ['recover', 'Cleans up after an interrupted change.'],
  ]],
  ['Keep a project right', [
    ['restore', 'Puts back what the lock lists, byte for byte.'],
    ['verify', 'Compares the project with its lock, for CI. Works offline.'],
    ['check', 'Asks GitHub whether a branch or tag in the lock moved.'],
    ['list', 'Lists the installed skills and the state of their files.'],
    ['doctor', 'Checks the project’s setup.'],
    ['import', 'Shows skills that other installers put there. Changes nothing.'],
  ]],
  ['Use the local catalog', [
    ['recommend', 'Suggests at most two skills for a task, or none.'],
    ['registry', 'Builds and serves a catalog on your computer.'],
    ['mcp', 'Lets a coding agent search that catalog.'],
    ['trust', 'Follows a signer’s approvals and revocations.'],
  ]],
];

export function textPages(site: Site, notices: string): Page[] {
  const { base } = site;
  return [
    docs(site, 'docs', 'Docs', 'Guides and references for dbg-skills: setup, commands, the read API, the MCP server and common questions.', html`
<p class="lead">DBG lists agent skills, shows what each one needs, and installs the ones you choose into a project, pinned to an exact commit. Start with the first guide if this is new to you.</p>
<ul class="doc-cards">
  <li><a href="${sitePath(base, 'docs/get-started')}"><strong>Get started</strong></a><span>Install the command, plan one skill, apply it and undo it.</span></li>
  <li><a href="${sitePath(base, 'docs/cli')}"><strong>Commands</strong></a><span>Every <code>dbg-skills</code> command, grouped by what it is for, and the exit codes.</span></li>
  <li><a href="${sitePath(base, 'docs/api')}"><strong>Read API</strong></a><span>The addresses that a local registry answers, and the snapshot format behind this website.</span></li>
  <li><a href="${sitePath(base, 'docs/mcp')}"><strong>MCP server</strong></a><span>Let a coding agent search your local catalog. Read-only, with no network access.</span></li>
  <li><a href="${sitePath(base, 'docs/faq')}"><strong>Questions</strong></a><span>What “blocked” and “not reviewed” mean, what DBG does not promise, and which agents work.</span></li>
</ul>
<h2>Before you start</h2>
<p>Nothing here needs an account. Installing skills changes files in your project only after you apply a plan you have read.</p>
<p>The format can still change before version 1.0.0. The <a href="${sitePath(base, 'roadmap')}">roadmap</a> says what works today.</p>`),
    docs(site, 'docs/get-started', 'Get started', 'Install dbg-skills from source, plan a skill, apply the plan and undo it.', html`
<p class="lead">You need Git and Node.js 22.18 or later. There is no npm package yet, so the command comes from a clone. The steps below take one skill from the catalog and install it into a project you choose.</p>
<h2>1. Get the command</h2>
${command(`git clone ${REPO}\ncd developers_became_god\nnpm install --global .`, 'Copy commands')}
<h2>2. Prepare your project</h2>
<p>Run this in the root of your project. It writes one settings file, <code>dbg-skills.json</code>.</p>
${command('dbg-skills init')}
<h2>3. Make a plan</h2>
${command('dbg-skills plan Atharv3142M/developers_became_god --ref main --skill plan-project-skills --output plan.json')}
<p>The plan lists every file, with the exact commit it comes from. Nothing in your project has changed yet. If something is unclear, such as a mention of another skill that nobody has reviewed, the plan says that it is blocked, and why.</p>
<p>The page of each skill in the <a href="${sitePath(base, 'explore')}">catalog</a> has this command with its commit filled in.</p>
<h2>4. Apply it</h2>
${command('dbg-skills apply plan.json')}
<p>Commit <code>dbg-skills.json</code> and the lock that it writes. On another computer, <code>dbg-skills restore</code> then puts back the same bytes.</p>
<h2>5. Check that your agent sees it</h2>
<p>Start a new session and call the skill by its name. <code>apply</code> prints how for each agent. An installed file is not proof that an agent uses it.</p>
<h2>Undo</h2>
${command('dbg-skills revert')}
<p>This takes back the last change. Files that you edited yourself are kept.</p>
<p>More in ${doc('docs/project.md', 'Install skills in a project')}.</p>`),
    docs(site, 'docs/cli', 'Commands', 'Every dbg-skills command and what it does.', html`
<p class="lead">Run <code>dbg-skills --help</code> for all options. Commands that read a repository need its name and a branch, tag or commit.</p>
${COMMANDS.map(([group, items]) => html`<h2>${group}</h2>${table(['Command', 'What it does'], items.map(([name, about]) => [html`<code>${name}</code>`, about]), group)}`)}
<h2>Exit codes</h2>
${table(['Code', 'Meaning'], [['0', 'Done'], ['1', 'Failed'], ['2', 'Wrong usage'], ['3', 'A blocked plan, edited files, moved refs or problems found']], 'Exit codes')}
<p>These are for the project commands. Set <code>GITHUB_TOKEN</code> to raise GitHub’s request limit.</p>`),
    docs(site, 'docs/api', 'Read API', 'The local read API of the DBG registry, and the public snapshot behind this website.', html`
<h2>The snapshot</h2>
<p>This website is built from one file, <a href="${base}catalog.json"><code>catalog.json</code></a>, in the format <code>dbg.catalog/v1</code>. It holds metadata only: no skill texts. The format can still change before version 1.0.0.</p>
<h2>The local API</h2>
<p>There is no public API. A registry on your computer answers these addresses while this command runs:</p>
${command('dbg-skills registry demo')}
${table(['Address', 'Answers'], [
      ['/v1/search', 'Search skills and packs'], ['/v1/skills/{id}', 'One skill with its dependency plan, files and versions'], ['/v1/skills/{id}/versions', 'Every observed version, oldest first'], ['/v1/skills/{id}/diff', 'What changed between two versions'],
      ['/v1/packages/{id}', 'One pack with its skills, manifests and hooks'], ['/v1/sources', 'Sources and the current revision of each channel'], ['/v1/changes', 'The change feed'],
    ].map(([path, about]) => [html`<code>${path}</code>`, about]), 'API addresses')}
<p>The full description is in ${doc('docs/openapi.json', 'the OpenAPI file')} and ${doc('docs/registry.md', 'the registry guide')}.</p>`),
    docs(site, 'docs/mcp', 'MCP server', 'Let a coding agent look up skills in your local DBG catalog.', html`
<p class="lead"><code>dbg-skills mcp</code> lets a coding agent search a catalog on your computer. It only reads: it can’t install, run or change anything, and it uses no network.</p>
<h2>Set it up in Claude Code</h2>
<p>Make a catalog first, then add the server with full paths:</p>
${command('dbg-skills registry demo --no-serve --data /path/to/catalog\nclaude mcp add dbg-skills -- dbg-skills mcp --data /path/to/catalog', 'Copy commands')}
<h2>Set it up in Codex</h2>
<p>Add this to <code>~/.codex/config.toml</code>:</p>
${code('[mcp_servers.dbg-skills]\ncommand = "dbg-skills"\nargs = ["mcp", "--data", "/path/to/catalog"]')}
<h2>Tools</h2>
${table(['Tool', 'Answers'], [
      ['search_skills', 'Which skills match one or two keywords'], ['get_skill_version', 'Source, commit, license evidence, files and reviews of a skill'], ['compare_versions', 'What differs between two recorded versions'],
      ['explain_install_plan', 'What installing a skill involves'], ['get_compatibility', 'Which agents it can be installed for, and whether a test was recorded'], ['get_revocation_status', 'Whether a signer that you trust revoked it'],
    ].map(([name, about]) => [html`<code>${name}</code>`, about]), 'MCP tools')}
<h2>What was tested</h2>
<p>Codex connects and lists the tools. A tool call by its model, and Claude Code with this server, are not tested yet. Descriptions in the catalog come from publishers, so keep your agent’s approval prompts on. Details are in ${doc('docs/mcp.md', 'the MCP guide')}.</p>`),
    docs(site, 'docs/faq', 'Questions', 'Short answers about what DBG does, what it does not do, and what its words mean.', html`
<h2>Is a listed skill safe?</h2><p>Nobody can promise that. DBG shows which commit it read, what the skill needs and what checks found. Read a skill before you use it.</p>
<h2>What does “mention not reviewed” mean?</h2><p>The skill’s text names another skill. It may be a requirement or just a hint. DBG doesn’t guess: a plan stays blocked until a reviewed recipe says which one it is.</p>
<h2>Why is there no install count or trending list?</h2><p>DBG doesn’t collect usage data, so it has no such numbers. When repository stars are shown, they come from GitHub and count the whole repository.</p>
<h2>Which agents work?</h2><p>The installer writes skills for ${Object.values(HOSTS).join(' and ')}. A skill’s page says whether anyone recorded a test of that version. Most say “untested”.</p>
<h2>Does this website install anything?</h2><p>No. It shows commands to copy. Only the <code>dbg-skills</code> command on your computer changes a project, and only when you apply a plan.</p>
<h2>Do I need an account?</h2><p>No. The catalog, the command and the local server work without one.</p>
<h2>How do I get a skill removed?</h2><p>Every source and skill page has a link to ask for it. See <a href="${sitePath(base, 'contact')}">Contact</a>.</p>
<h2>How is DBG related to the publishers?</h2><p>It isn’t. DBG is an independent project. Listing a repository doesn’t mean that its publisher, Anthropic, OpenAI or NVIDIA endorses it.</p>`),
    plain('roadmap', 'Roadmap', 'What works in DBG today and what is planned next.', html`
<h2>Works today</h2><ul><li>Scan a public repository at one commit, with its dependencies and license evidence.</li><li>Plan, apply, restore and undo an install for Claude Code and Codex.</li><li>Run a catalog and a read-only MCP server on your own computer.</li><li>This website, as a preview.</li></ul>
<h2>In progress</h2><ul><li>NVIDIA SkillSpector as an optional second scanner.</li><li>More sources, each looked at before it is added.</li><li>Recorded tests of installs in real agents.</li><li>Better recommendations, measured on tasks that were set aside for testing.</li></ul>
<h2>Not decided</h2><ul><li>Publishing the npm package.</li><li>A public API or MCP server.</li><li>A signer for approvals and revocations.</li></ul>
<p>Progress is tracked in ${doc('docs/development-status.md', 'the development status')}. There are no dates, because none are promised.</p>`),
    plain('contribute', 'Contribute', 'How to help with DBG: report a wrong entry, suggest a source or change the code.', html`
<ul><li><strong>A catalog entry is wrong:</strong> use the link on its page. It fills in the commit and the hash.</li><li><strong>A source is missing:</strong> suggest it on the <a href="${sitePath(base, 'sources')}">sources page</a>.</li><li><strong>You want to change the code:</strong> start with ${doc('CONTRIBUTING.md', 'the contributor guide')}. The tests run offline.</li></ul>
<p>The code is on <a href="${REPO}">GitHub</a> under the Apache License 2.0.</p>`),
    plain('contact', 'Contact', 'How to reach the DBG project.', html`
<p><strong>A vulnerability:</strong> <a href="${REPO}/security/advisories/new" rel="noreferrer">report it privately on GitHub</a>.</p>
<p><strong>Anything else</strong>, including a request to take a skill or a source out: <a href="${REPO}/issues" rel="noreferrer">open an issue on GitHub</a>. Issues are public.</p>
<p class="note"><strong>Draft.</strong> A support address has not been chosen yet.</p>`, true),
    plain('privacy', 'Privacy', 'A draft of the DBG privacy text.', html`
<p class="note"><strong>Draft.</strong> The project’s owner has not approved this text, and no lawyer has read it.</p>
<h2>This website</h2><p>It has no accounts, ads, analytics or cookies, and loads nothing from other sites. Search runs in your browser, but the words you look for become part of the page’s address. The web host receives them when that page loads. Your choice of light or dark colours is stored in your browser.</p>
<p>The company that hosts the site will see your network address, as with any website. The site is hosted on GitHub Pages, so GitHub’s own privacy statement covers its logs.</p>
<h2>The command</h2><p><code>dbg-skills</code> sends nothing to the project. Commands that read a repository contact GitHub, which then sees your network address, and your token if you set one. ${doc('docs/privacy.md', 'The full table')} lists each command.</p>`, true),
    plain('terms', 'Terms', 'A placeholder for the DBG terms of use.', html`
<p class="note"><strong>Draft.</strong> There are no approved terms yet. The owner has to supply them, with the name and address of whoever runs the site.</p>
<p>Until then, two facts: DBG’s code is under the Apache License 2.0, which comes without warranty. Each listed skill belongs to its publisher and keeps its own license.</p>`, true),
    plain('notices', 'Third-party notices', 'Licenses of the material from other projects on this website.', html`
<p>Names and descriptions of skills come from their publishers. The site uses the Atkinson Hyperlegible fonts under the <a href="${base}${site.assets}/fonts/OFL.txt">SIL Open Font License</a>.</p><div class="scroll" tabindex="0" role="region" aria-label="Notices"><pre class="notices">${notices}</pre></div>`, true),
    {
      path: '404.html', title: 'Page not found', description: 'There is no page at this address.', hidden: true,
      body: html`<div class="wide lost"><h1>There is no page here</h1><p>The address may be mistyped, or the skill left the catalog.</p>
<form class="search" role="search" action="${sitePath(base, 'explore')}" method="get"><label for="q">Search skills</label><div class="search-row"><input id="q" name="q" type="search" maxlength="200" autocomplete="off"><button type="submit">Search</button></div></form>
<p><a href="${base}">Go to the home page</a> or <a href="${sitePath(base, 'explore')}">look through all skills</a>.</p></div>`,
    },
  ];
}

