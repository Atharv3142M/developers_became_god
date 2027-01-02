// Pages that explain things. They describe what works today.

import { html, sitePath, type Markup, type Renderable } from '../client/html.js';
import { HOSTS } from '../client/words.js';
import { code, command, LEGAL_PAGES, REPO, table, type Page, type Site } from '../ui.ts';

const doc = (file: string, label: string): Markup => html`<a href="${REPO}/blob/main/${file}">${label}</a>`;

/** The side navigation of every docs page. The first entry is the docs index. */
export const DOCS: Array<[path: string, label: string]> = [
  ['docs', 'Overview'],
  ['docs/get-started', 'Get started'],
  ['docs/cli', 'Commands'],
  ['docs/configuration', 'Configuration'],
  ['docs/troubleshooting', 'Troubleshooting'],
  ['docs/api', 'Read API'],
  ['docs/mcp', 'MCP server'],
  ['docs/security-model', 'Security model'],
  ['docs/submit', 'Submit a skill'],
  ['docs/migration', 'Migration'],
  ['docs/versions', 'Versions'],
  ['docs/faq', 'Questions'],
];

/** A search box for the docs. It needs JavaScript; without it, the side navigation is the way in. */
function docSearch(): Markup {
  return html`<form class="search docs-search js-only" role="search" data-docs-search><label for="docs-q">Search the docs</label><div class="search-row"><input id="docs-q" name="q" type="search" maxlength="200" autocomplete="off"><button type="submit">Search</button></div><p class="quiet" data-docs-status aria-live="polite"></p><ul class="docs-results" data-docs-results></ul></form>`;
}

function docs(site: Site, path: string, title: string, description: string, body: Renderable): Page {
  return {
    path: `${path}/`,
    section: 'docs',
    title,
    description,
    scripts: ['docs-search.js'],
    body: html`<div class="wide docs"><nav class="docs-nav" aria-label="Documentation"><ul>${DOCS.map(([to, label]) => html`<li><a href="${sitePath(site.base, to)}"${to === path ? html` aria-current="page"` : ''}>${label}</a></li>`)}</ul></nav>
<article class="prose"><h1>${title}</h1>${docSearch()}${body}</article></div>`,
  };
}

function plain(path: string, title: string, description: string, body: Renderable, hidden = false): Page {
  return {
    path: `${path}/`,
    title,
    description,
    hidden,
    body: html`<div class="wide"><article class="prose"><h1>${title}</h1>${body}</article></div>`,
  };
}

/** Name, what it does. A test compares the names with the program's own help. */
export const COMMANDS: Array<[group: string, items: Array<[command: string, about: string]>]> = [
  [
    'Look at a public skill',
    [
      ['scan', 'Reads a repository at one commit and prints what it holds as JSON.'],
      ['passport', 'Shows everything known about one skill, and what nobody has checked.'],
      ['license', 'Lists the license evidence for each skill.'],
      ['diff', 'Shows what changed in a skill, and in what it needs, between two versions. Installs nothing.'],
      ['explain', 'Shows what a skill needs from its pack and why, and whether it can be installed alone.'],
      ['security', 'Analyzes one skill and everything it needs. Changes nothing.'],
    ],
  ],
  [
    'Change a project',
    [
      ['init', 'Writes the settings file. Choose the agents with --host.'],
      [
        'plan',
        'Works out an install, update or removal, and changes nothing. --remove takes skills out; --sync follows a changed host list and puts back missing files.',
      ],
      [
        'impact',
        'Shows what a saved plan changes about each skill. Only a plan made for the project as it is now works; an older one is refused.',
      ],
      ['apply', 'Carries out exactly that plan, or nothing.'],
      ['revert', 'Undoes the last change made on this computer.'],
      ['recover', 'Cleans up after an interrupted change.'],
    ],
  ],
  [
    'Keep a project right',
    [
      ['restore', 'Puts back what the lock lists, byte for byte.'],
      ['verify', 'Compares the project with its lock, for CI. Works offline.'],
      ['check', 'Asks GitHub whether a branch or tag in the lock moved.'],
      ['list', 'Lists the installed skills and the state of their files.'],
      ['doctor', 'Checks the project’s setup.'],
      ['import', 'Shows skills that other installers put there. Changes nothing.'],
    ],
  ],
  [
    'Use the local catalog',
    [
      ['recommend', 'Suggests at most two skills for a task, or none.'],
      ['registry', 'Builds and serves a catalog on your computer.'],
      ['mcp', 'Lets a coding agent search that catalog.'],
      ['trust', 'Follows a signer’s approvals and revocations.'],
    ],
  ],
];

export function textPages(site: Site, notices: string): Page[] {
  const { base } = site;
  return [
    docs(
      site,
      'docs',
      'Docs',
      'Guides and references for dbg-skills: setup, commands, the read API, the MCP server and common questions.',
      html`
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
<p>A change to the format gets a new version number. The <a href="${sitePath(base, 'roadmap')}">roadmap</a> says what works today.</p>`,
    ),
    docs(
      site,
      'docs/get-started',
      'Get started',
      'Install dbg-skills from source, plan a skill, apply the plan and undo it.',
      html`
<p class="lead">You need Git and Node.js 22.18 or later. There is no npm package yet, so the command comes from a clone. The steps below take one skill from the catalog and install it into a project you choose.</p>
<h2>1. Get the command</h2>
<p>Download <code>atharv3142m-developers-became-god-1.0.0.tgz</code> and <code>SHA256SUMS</code> from the <a href="${REPO}/releases/tag/v1.0.0" rel="noreferrer">v1.0.0 release</a>, and check the file. Then:</p>
${command('npm install --global ./atharv3142m-developers-became-god-1.0.0.tgz', 'Copy commands')}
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
<p>More in ${doc('docs/project.md', 'Install skills in a project')}.</p>`,
    ),
    docs(
      site,
      'docs/cli',
      'Commands',
      'Every dbg-skills command and what it does.',
      html`
<p class="lead">Run <code>dbg-skills --help</code> for all options. Commands that read a repository need its name and a branch, tag or commit.</p>
${COMMANDS.map(
  ([group, items]) =>
    html`<h2>${group}</h2>${table(
      ['Command', 'What it does'],
      items.map(([name, about]) => [html`<code>${name}</code>`, about]),
      group,
    )}`,
)}
<h2>Exit codes</h2>
${table(
  ['Code', 'Meaning'],
  [
    ['0', 'Done'],
    ['1', 'Failed'],
    ['2', 'Wrong usage'],
    ['3', 'A blocked plan, edited files, moved refs or problems found'],
  ],
  'Exit codes',
)}
<p>These are for the project commands. Set <code>GITHUB_TOKEN</code> to raise GitHub’s request limit.</p>`,
    ),
    docs(
      site,
      'docs/api',
      'Read API',
      'The local read API of the DBG registry, and the public snapshot behind this website.',
      html`
<h2>The snapshot</h2>
<p>This website is built from one file, <a href="${base}catalog.json"><code>catalog.json</code></a>, in the format <code>dbg.catalog/v1</code>. It holds metadata only: no skill texts. A change to the format gets a new version number.</p>
<h2>The local API</h2>
<p>There is no public API. A registry on your computer answers these addresses while this command runs:</p>
${command('dbg-skills registry demo')}
${table(
  ['Address', 'Answers'],
  [
    ['/v1/search', 'Search skills and packs'],
    ['/v1/skills/{id}', 'One skill with its dependency plan, files and versions'],
    ['/v1/skills/{id}/versions', 'Every observed version, oldest first'],
    ['/v1/skills/{id}/diff', 'What changed between two versions'],
    ['/v1/packages/{id}', 'One pack with its skills, manifests and hooks'],
    ['/v1/sources', 'Sources and the current revision of each channel'],
    ['/v1/changes', 'The change feed'],
  ].map(([path, about]) => [html`<code>${path}</code>`, about]),
  'API addresses',
)}
<p>The full description is in ${doc('docs/openapi.json', 'the OpenAPI file')} and ${doc('docs/registry.md', 'the registry guide')}.</p>`,
    ),
    docs(
      site,
      'docs/mcp',
      'MCP server',
      'Let a coding agent look up skills in your local DBG catalog.',
      html`
<p class="lead"><code>dbg-skills mcp</code> lets a coding agent search a catalog on your computer. It only reads: it can’t install, run or change anything, and it uses no network.</p>
<h2>Set it up in Claude Code</h2>
<p>Make a catalog first, then add the server with full paths:</p>
${command('dbg-skills registry demo --no-serve --data /path/to/catalog\nclaude mcp add dbg-skills -- dbg-skills mcp --data /path/to/catalog', 'Copy commands')}
<h2>Set it up in Codex</h2>
<p>Add this to <code>~/.codex/config.toml</code>:</p>
${code('[mcp_servers.dbg-skills]\ncommand = "dbg-skills"\nargs = ["mcp", "--data", "/path/to/catalog"]')}
<h2>Tools</h2>
${table(
  ['Tool', 'Answers'],
  [
    ['search_skills', 'Which skills match one or two keywords'],
    ['get_skill_version', 'Source, commit, license evidence, files and reviews of a skill'],
    ['compare_versions', 'What differs between two recorded versions'],
    ['explain_install_plan', 'What installing a skill involves'],
    ['get_compatibility', 'Which agents it can be installed for, and whether a test was recorded'],
    ['get_revocation_status', 'Whether a signer that you trust revoked it'],
  ].map(([name, about]) => [html`<code>${name}</code>`, about]),
  'MCP tools',
)}
<h2>What was tested</h2>
<p>Codex connects and lists the tools. A tool call by its model, and Claude Code with this server, are not tested yet. Descriptions in the catalog come from publishers, so keep your agent’s approval prompts on. Details are in ${doc('docs/mcp.md', 'the MCP guide')}.</p>`,
    ),
    docs(
      site,
      'docs/faq',
      'Questions',
      'Short answers about what DBG does, what it does not do, and what its words mean.',
      html`
<h2>Is a listed skill safe?</h2><p>Nobody can promise that. DBG shows which commit it read, what the skill needs and what checks found. Read a skill before you use it.</p>
<h2>What does “dependency review pending” mean?</h2><p>The skill’s text names another skill, and nobody has checked yet whether it is needed. It may be a requirement or just a hint. DBG doesn’t guess: the plan stays on hold until a reviewed recipe says which one it is.</p>
<h2>Why is there no install count or trending list?</h2><p>DBG doesn’t collect usage data, so it has no such numbers. When repository stars are shown, they come from GitHub and count the whole repository.</p>
<h2>Which agents work?</h2><p>The installer writes skills for ${Object.values(HOSTS).join(' and ')}. A skill’s page says whether anyone recorded a test of that version. Most say “untested”.</p>
<h2>Does this website install anything?</h2><p>No. It shows commands to copy. Only the <code>dbg-skills</code> command on your computer changes a project, and only when you apply a plan.</p>
<h2>Do I need an account?</h2><p>No. The catalog, the command and the local server work without one.</p>
<h2>How do I get a skill removed?</h2><p>Every source and skill page has a link to ask for it. See <a href="${sitePath(base, 'contact')}">Contact</a>.</p>
<h2>How is DBG related to the publishers?</h2><p>It isn’t. DBG is an independent project. Listing a repository doesn’t mean that its publisher, Anthropic, OpenAI or NVIDIA endorses it.</p>`,
    ),
    docs(
      site,
      'docs/configuration',
      'Configuration',
      'The dbg-skills.json settings file: its fields, the two hosts and when to change them.',
      html`
<p class="lead">One settings file in the root of your project decides which agents get skills and whether skills that carry scripts may be installed. <code>init</code> writes it, and you commit it with the lock.</p>
<h2>Write it</h2>
${command('dbg-skills init --host claude-code')}
<p>Without <code>--host</code>, <code>init</code> looks for files such as <code>CLAUDE.md</code> or <code>AGENTS.md</code> and falls back to both hosts. Use <code>--host claude-code,codex</code> to name both.</p>
<h2>What it contains</h2>
${code('{\n  "schemaVersion": "dbg.project/v1",\n  "hosts": [\n    "claude-code"\n  ],\n  "allowPrivileged": false\n}')}
${table(
  ['Field', 'Meaning'],
  [
    [html`<code>schemaVersion</code>`, 'The format of the file. Only <code>dbg.project/v1</code> exists so far.'],
    [
      html`<code>hosts</code>`,
      'Agents that get the skills: <code>claude-code</code> and <code>codex</code>. Nothing else is supported.',
    ],
    [
      html`<code>allowPrivileged</code>`,
      'Set to <code>true</code> to allow a skill that carries scripts, pre-approved tools, hooks or a command that runs on load. It stays <code>false</code> until you have read those files.',
    ],
  ],
  'Settings',
)}
<h2>Change it</h2>
<p>Edit the file, then run <code>dbg-skills plan</code> again. A plan made before the change still describes the old hosts. Nothing is written until you run <code>dbg-skills apply</code> on a new plan.</p>
<p>The field list is in ${doc('docs/project.md', 'the project guide')}, and the schema is in ${doc('docs/schemas/dbg.project.v1.schema.json', 'the schemas folder')}.</p>`,
    ),
    docs(
      site,
      'docs/troubleshooting',
      'Troubleshooting',
      'What the common messages of dbg-skills mean, and what to do next.',
      html`
<p class="lead">Each entry starts with the message that you see. None of these steps changes a project unless it says so.</p>
<h2>“Another process is using this project”</h2>
<p>A change is already running, or a lock was left behind. Look at the lock file that the message names. Do not delete it while a <code>dbg-skills</code> process is still running.</p>
<p>When nothing is running, <code>recover</code> cleans up after an interrupted change:</p>
${command('dbg-skills recover')}
<p>On Windows, a lock could look live after a crash, because the system can give the dead process’s number to a new one. The fix for this is in 1.0.0.</p>
<p>On macOS the same case is rare. If a crashed process’s number has been reused, the lock has to be removed by hand. The full steps are in the <a href="${REPO}/releases/tag/v1.0.0" rel="noreferrer">v1.0.0 release notes</a>, under “Stale lock recovery”. Read them before you change anything.</p>
<p>Keep the lock in place when any check is unclear. Do not delete it because of the message alone. An empty process search is not proof that no DBG process is running. Command lines that Windows cannot show, and processes started by the npm shortcut, are not fully covered by those checks, so treat them as a stop. The steps were tested on Linux and on one Windows PC. They were not run on macOS.</p>
<h2>“The project does not match its lock”</h2>
<p>Before the first apply there is no lock, so this is expected. Otherwise, a file was edited, added or removed by hand. <code>verify</code> lists what differs and changes nothing:</p>
${command('dbg-skills verify')}
<p><code>verify</code> exits with code 3 when files differ. To put the lock’s files back, run <code>dbg-skills restore</code>. Files you edited yourself are replaced, so copy any changes out first.</p>
<h2>A plan is blocked</h2>
<p>The plan names what stops it: a mention of another skill that nobody has reviewed, or a skill with scripts while <code>allowPrivileged</code> is <code>false</code>. Read the files it names. Then pick another skill, set the setting if you accept the risk, or use a reviewed recipe with <code>--recipe</code>.</p>
<h2>The GitHub limit is reached</h2>
<p>Commands that read a repository can hit GitHub’s request limit. Set <code>GITHUB_TOKEN</code> to a token without any scopes. It only raises the limit and gives no extra access.</p>
<h2>Did a skill change upstream?</h2>
${command('dbg-skills check')}
<p><code>check</code> asks GitHub whether a branch or tag in the lock moved. It changes nothing. It needs the network.</p>
<h2>Is the project healthy?</h2>
${command('dbg-skills doctor')}
<p><code>doctor</code> checks the files only. Start the host and call a skill to confirm that it loaded.</p>`,
    ),
    docs(
      site,
      'docs/security-model',
      'Security model',
      'What DBG protects, what it does not, and why no result from a scanner means that a skill is safe.',
      html`
<p class="lead">DBG shows what a skill is and needs, and installs only the exact version that you read. It does not run skills, and it cannot promise that a skill is safe.</p>
<h2>What DBG protects</h2>
<ul><li>Your files, accounts and secrets, which a coding agent can reach.</li><li>The exact match between what you approved and what gets installed.</li><li>The lock’s history, and any list of revoked skills.</li><li>Your GitHub token, if you set one.</li></ul>
<h2>What it does not do</h2>
<ul><li>It does not run a skill, its scripts or its hooks during a scan or a plan.</li><li>It does not judge whether a skill works well.</li><li>It does not stop a skill from doing harm once your agent loads it.</li></ul>
<h2>Scanners look for known patterns</h2>
<p>The native checks and the optional SkillSpector scanner both look for known patterns. They miss new ones, and they also report harmless text, such as a guide that quotes an attack. <strong>No result means nothing was found. It does not mean that a skill is safe.</strong></p>
<p>SkillSpector is a separate program. It is not in a sandbox, runs with your rights, and is not installed by DBG. Read ${doc('docs/security-scanning.md', 'the scanning guide')} before you turn it on.</p>
<h2>Report a problem in DBG</h2>
<p>Report a security problem privately on GitHub, not in a public issue: <a href="${REPO}/security/advisories/new" rel="noreferrer">report it privately</a>. The full analysis is in ${doc('docs/threat-model.md', 'the threat model')}.</p>`,
    ),
    docs(
      site,
      'docs/submit',
      'Submit a skill',
      'How a skill or a source gets into the DBG catalog, and what keeps one out.',
      html`
<p class="lead">DBG does not accept uploads. It reads public GitHub repositories, each at a pinned commit, and lists only the skills it can license-check.</p>
<h2>Which skills are listed</h2>
<p>A skill is listed only when its license text is recognized word for word as a permissive license, and nothing in its files says otherwise. A skill with no license text, a changed license text, a share-alike or copyleft license, or a plain “Proprietary” is left out. This page shows what the catalog recorded.</p>
<h2>Suggest a source</h2>
<p>A source is a public repository. Suggest one on the <a href="${sitePath(base, 'sources')}">sources page</a>. Someone looks at its license and content before it is added. Each source is pinned to one commit and a numeric GitHub id.</p>
<h2>Take a source or a skill out</h2>
<p>If you publish a repository that DBG reads and you don’t want it listed, ask for its removal on the sources page. You don’t need to give a reason. Removal hides the source from the next snapshot, and the change is recorded.</p>
<h2>Report a wrong entry</h2>
<p>Use the link on the skill’s page. It fills in the commit and the hash. For anything else, see <a href="${sitePath(base, 'contact')}">Contact</a>.</p>`,
    ),
    docs(
      site,
      'docs/migration',
      'Migration',
      'What changes between versions of dbg-skills, and what you must do after an upgrade.',
      html`
<p class="lead">1.0.0 is the first stable release. Before it, 1.0.0-rc.1 was a preview, and there is no earlier stable release to migrate from. Notes for later releases will be added here.</p>
<h2>Plans made before the security field</h2>
<p>A plan now has a <code>security</code> field. A plan made by an older version must be made again before you apply it:</p>
${command('dbg-skills plan <owner/name> --ref <ref> --skill <name> --output plan.json\ndbg-skills apply plan.json')}
<h2>Locks</h2>
<p>Older locks still load. The lock keeps a summary of license evidence, and a lock written by an older version is read as it was. Going back to an older <code>dbg-skills</code> works while it reads the lock’s format. The formats are described in ${doc('docs/formats.md', 'the format guide')}.</p>
<h2>After any upgrade</h2>
${command('dbg-skills verify')}
<p>If <code>verify</code> reports a difference you don’t expect, run <code>dbg-skills revert</code> to undo the last change, then read <a href="${sitePath(base, 'docs/troubleshooting')}">Troubleshooting</a>.</p>`,
    ),
    docs(
      site,
      'docs/versions',
      'Versions',
      'What each version of dbg-skills has, and how to install that exact one.',
      html`
<p class="lead">The current release is 1.0.0, a stable release on GitHub. It is not on npm, in a plugin directory or in a marketplace.</p>
<h2>1.0.0</h2>
<p>The release notes, with the full test evidence, are on <a href="${REPO}/releases/tag/v1.0.0" rel="noreferrer">the v1.0.0 release page</a>. The files are:</p>
<ul><li><code>atharv3142m-developers-became-god-1.0.0.tgz</code>, the package. Install this one.</li><li><code>developers-became-god-claude-1.0.0.zip</code>, a skills-only plugin package for Claude hosts.</li><li><code>developers-became-god-openai-1.0.0.zip</code>, a skills-only plugin package for OpenAI hosts.</li></ul>
<h2>Install this version</h2>
<p>Requires Node.js 22.18 or later. Download the <code>.tgz</code> and <code>SHA256SUMS</code> from the release page, and check the file before you install it.</p>
${command('sha256sum --ignore-missing -c SHA256SUMS\nnpm install --global ./atharv3142m-developers-became-god-1.0.0.tgz', 'Copy commands')}
<p>On macOS, use <code>shasum -a 256 &lt;file&gt;</code>. On Windows PowerShell, use <code>Get-FileHash &lt;file&gt; -Algorithm SHA256</code>. Compare the result with the value below.</p>
<h2>Checksums (SHA-256)</h2>
<ul><li><code>atharv3142m-developers-became-god-1.0.0.tgz</code>: <code>ca9a60cc547299713e21182d4971fb333e19bae1aaa12bbe6533b8d9558acf66</code></li><li><code>developers-became-god-claude-1.0.0.zip</code>: <code>9beb516e3be572b56013d42548948c0d72fc733533d75bcb58de33eed541b785</code></li><li><code>developers-became-god-openai-1.0.0.zip</code>: <code>809c642c70f060cd70e2c1d3b8337438fadffea5175e334671f1d03b4a89bd33</code></li></ul>
<h2>Known limits</h2>
<ul>
<li><strong>Recommendations are experimental.</strong> On a held-out test set, the top suggestion was right for 29 of 60 requests that had a fitting skill (48%). It gave a suggestion for 2 of 30 requests that had no fitting skill. The 70% goal is not met.</li>
<li><strong>No complete security scan is published.</strong> A missing scan is shown as missing, never as a pass. DBG does not tell you that a skill is safe. See <a href="${sitePath(base, 'security')}">Security</a>.</li>
<li><strong>SkillSpector has no catalog results.</strong> No skill in the catalog has a published SkillSpector result: 0 of 450 distinct skills. It is optional and runs on Linux only.</li>
<li><strong>Upgrades on macOS were not tested.</strong> Upgrades and rollbacks were tested on Linux and Windows.</li>
<li><strong>A rare stale lock on macOS.</strong> If a crashed process's number has been reused, the lock has to be removed by hand. Those steps were not run on macOS. See <a href="${sitePath(base, 'docs/troubleshooting')}">Troubleshooting</a>.</li>
<li><strong>Real-host skill execution was not tested.</strong> No skill was run from the final plugin files in a host. Host tests covered discovery and uninstall only, in Claude Code 2.1.358 and Codex 0.149.1 on Windows.</li>
<li><strong>The busy message may suggest deleting a lock whose owner is still alive.</strong> Follow the recovery steps before you delete anything. Changing the message is planned after 1.0.0.</li>
<li><strong>The Windows build of the <code>.tgz</code> differs from the official file in one file mode.</strong> Use the official file and check it against <code>SHA256SUMS</code>.</li>
<li><strong>The Superpowers recipe is a draft written by an AI agent.</strong> No person has confirmed it.</li>
<li><strong>Scope.</strong> Only public repositories on github.com work. There is no npm package, no hosted MCP server, no marketplace listing and no signer.</li>
</ul>
<h2>Upgrade from 1.0.0-rc.1</h2>
<p>Install the 1.0.0 <code>.tgz</code>, run <code>dbg-skills verify</code>, and make new plans. A plan made by 1.0.0-rc.1 is refused by 1.0.0, so it must be made again. To roll back, run <code>dbg-skills revert</code> with 1.0.0, then install the rc.1 <code>.tgz</code> from the <a href="${REPO}/releases/tag/v1.0.0-rc.1" rel="noreferrer">v1.0.0-rc.1 release</a>.</p>
<h2>Preview: 1.0.0-rc.1</h2>
<p>The first preview. It installs skills for Claude Code and Codex, and runs a catalog and a read-only MCP server on your computer. Details are in ${doc('CHANGELOG.md', 'the changelog')}.</p>
<h2>Unreleased, on main</h2>
<ul><li><code>plan</code>, <code>apply</code>, <code>impact</code>, <code>doctor</code> and the Passport read saved security reports.</li><li><code>explain</code> shows which other skills of a pack a skill needs.</li><li><code>security</code> analyzes one skill and everything it needs, with SkillSpector as an optional scanner.</li><li><code>recover</code> removes a half-written lock file.</li></ul>
<p>A clone of <code>main</code> has these changes. A clone of <code>v1.0.0</code> does not.</p>`,
    ),
    plain(
      'roadmap',
      'Roadmap',
      'What works in DBG today and what is planned next.',
      html`
<h2>Works today</h2><ul><li>Scan a public repository at one commit, with its dependencies and license evidence.</li><li>Plan, apply, restore and undo an install for Claude Code and Codex.</li><li>Run a catalog and a read-only MCP server on your own computer.</li><li>This website.</li></ul>
<h2>In progress</h2><ul><li>NVIDIA SkillSpector as an optional second scanner.</li><li>More sources, each looked at before it is added.</li><li>Recorded tests of installs in real agents.</li><li>Better recommendations, measured on tasks that were set aside for testing.</li></ul>
<h2>Not decided</h2><ul><li>Publishing the npm package.</li><li>A public API or MCP server.</li><li>A signer for approvals and revocations.</li></ul>
<p>Progress is tracked in ${doc('docs/development-status.md', 'the development status')}. There are no dates, because none are promised.</p>`,
    ),
    plain(
      'contribute',
      'Contribute',
      'How to help with DBG: report a wrong entry, suggest a source or change the code.',
      html`
<ul><li><strong>A catalog entry is wrong:</strong> use the link on its page. It fills in the commit and the hash.</li><li><strong>A source is missing:</strong> suggest it on the <a href="${sitePath(base, 'sources')}">sources page</a>.</li><li><strong>You want to change the code:</strong> start with ${doc('CONTRIBUTING.md', 'the contributor guide')}. The tests run offline.</li></ul>
<p>The code is on <a href="${REPO}">GitHub</a> under the Apache License 2.0.</p>`,
    ),
    plain(
      'contact',
      'Contact',
      'How to reach the DBG project.',
      html`
<p><strong>A vulnerability:</strong> <a href="${REPO}/security/advisories/new" rel="noreferrer">report it privately on GitHub</a>.</p>
<p><strong>Anything else</strong>, including general support and a request to take a skill or a source out: <a href="${REPO}/issues" rel="noreferrer">open an issue on GitHub Issues</a>. Issues are public, so do not put private details in them.</p>`,
    ),
    plain(
      'privacy',
      'Privacy',
      'A draft of the DBG privacy text.',
      html`
<p class="note"><strong>Draft.</strong> The project’s owner has not approved this text, and no lawyer has read it.</p>
<h2>This website</h2><p>It has no accounts, ads, analytics or cookies, and loads nothing from other sites. Search runs in your browser, but the words you look for become part of the page’s address. The web host receives them when that page loads. Your choice of light or dark colours is stored in your browser.</p>
<p>The company that hosts the site will see your network address, as with any website. The site is hosted on GitHub Pages, so GitHub’s own privacy statement covers its logs.</p>
<h2>The command</h2><p><code>dbg-skills</code> sends nothing to the project. Commands that read a repository contact GitHub, which then sees your network address, and your token if you set one. ${doc('docs/privacy.md', 'The full table')} lists each command.</p>`,
      true,
    ),
    plain(
      'terms',
      'Terms',
      'A placeholder for the DBG terms of use.',
      html`
<p class="note"><strong>Draft.</strong> There are no approved terms yet. The owner has to supply them, with the name and address of whoever runs the site.</p>
<p>Until then, two facts: DBG’s code is under the Apache License 2.0, which comes without warranty. Each listed skill belongs to its publisher and keeps its own license.</p>`,
      true,
    ),
    plain(
      'notices',
      'Third-party notices',
      'Licenses of the material from other projects on this website.',
      html`
<p>Names and descriptions of skills come from their publishers. The site uses the Atkinson Hyperlegible fonts under the <a href="${base}${site.assets}/fonts/OFL.txt">SIL Open Font License</a>.</p><div class="scroll" tabindex="0" role="region" aria-label="Notices"><pre class="notices">${notices}</pre></div>`,
      true,
    ),
    {
      path: '404.html',
      title: 'Page not found',
      description: 'There is no page at this address.',
      hidden: true,
      body: html`<div class="wide lost"><h1>There is no page here</h1><p>The address may be mistyped, or the skill left the catalog.</p>
<form class="search" role="search" action="${sitePath(base, 'explore')}" method="get"><label for="q">Search skills</label><div class="search-row"><input id="q" name="q" type="search" maxlength="200" autocomplete="off"><button type="submit">Search</button></div></form>
<p><a href="${base}">Go to the home page</a> or <a href="${sitePath(base, 'explore')}">look through all skills</a>.</p></div>`,
    },
  ].filter((page) => site.legal || !LEGAL_PAGES.includes(page.path.replace(/\/$/, '')));
}
