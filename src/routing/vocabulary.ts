// Words that mean about the same in a software task, written by hand from
// general knowledge. It names no skill and no source (docs/evaluation.md).

/**
 * Topic → words and two-word phrases that point at it. A word may stand in more
 * than one topic. Word endings are handled in match.ts, so one form is enough.
 */
export const TOPICS: Record<string, string[]> = {
  // Finding and fixing problems
  debugging: ['debug', 'diagnose', 'troubleshoot', 'investigate', 'root cause', 'track down', 'stack trace', 'reproduce', 'crash', 'hang', 'exception', 'broken', 'broke', 'stopped working', 'error message', 'typeerror', 'segfault', 'flaky', 'intermittent', 'go wrong'],
  failure: ['fail', 'failure', 'broken', 'break', 'broke', 'crash', 'bug', 'error', 'exception', 'throws', 'regression', 'stopped working', 'hang', 'typeerror', 'segfault', 'flaky', 'undefined', 'null pointer', 'freeze'],
  performance: ['performance', 'slow', 'fast', 'faster', 'speed', 'latency', 'optimize', 'profiling', 'bottleneck', 'lag', 'sluggish', 'load', 'web vitals', 'lighthouse', 'janky', 'jank', 'stutter', 'seconds', 'timeout', 'memory leak'],
  observability: ['observability', 'monitoring', 'logging', 'logs', 'metrics', 'tracing', 'alerting', 'telemetry', 'instrumentation', 'opentelemetry', 'prometheus', 'grafana', 'sentry', 'datadog', 'log line', 'trace id'],
  // Writing and checking code
  testing: ['test', 'assertion', 'coverage', 'jest', 'vitest', 'pytest', 'junit', 'mocha', 'rspec'],
  'test-first': ['tdd', 'test driven', 'test first', 'red green'],
  browser: ['browser', 'chrome', 'firefox', 'safari', 'dom', 'devtools', 'playwright', 'cypress', 'selenium', 'puppeteer'],
  review: ['review', 'reviewer', 'feedback', 'critique', 'second opinion', 'look over', 'diff', 'code review'],
  simplification: ['simplify', 'simplification', 'refactor', 'readable', 'readability', 'clean up', 'cleanup', 'nesting', 'nested', 'complexity', 'untangle', 'messy', 'tidy', 'duplication', 'duplicate', 'duplicated', 'spaghetti', 'restructure', 'unreadable', 'hard to'],
  api: ['api', 'endpoint', 'rest', 'graphql', 'grpc', 'openapi', 'swagger', 'webhook', 'pagination', 'status code', 'json response'],
  types: ['type', 'typing', 'interface', 'contract', 'typescript'],
  // Interfaces people use
  frontend: ['frontend', 'front end', 'ui', 'component', 'layout', 'css', 'html', 'responsive', 'react', 'vue', 'svelte', 'angular', 'tailwind', 'modal', 'button', 'dropdown'],
  accessibility: ['accessibility', 'accessible', 'a11y', 'wcag', 'screen reader', 'aria', 'contrast', 'keyboard navigation'],
  // Data and safety
  database: ['database', 'sql', 'postgres', 'postgresql', 'mysql', 'sqlite', 'mongodb', 'redis', 'orm', 'schema', 'column', 'query'],
  migration: ['migrate', 'migration', 'migrating', 'downtime'],
  deprecation: ['deprecate', 'deprecation', 'sunset', 'retire', 'phase out', 'legacy', 'obsolete'],
  security: ['security', 'secure', 'vulnerability', 'attack', 'attacker', 'exploit', 'hacker', 'injection', 'xss', 'csrf', 'owasp', 'hardening', 'malicious', 'untrusted', 'pentest', 'sanitize', 'security hole', 'penetration', 'audit', 'secrets', 'leaked'],
  authentication: ['authentication', 'auth', 'login', 'sign in', 'password', 'oauth', 'sso', 'jwt', 'session cookie', 'log in', 'logged in', 'sessions', 'permission'],
  privacy: ['privacy', 'gdpr', 'ccpa', 'personal data', 'pii'],
  dependency: ['dependency', 'package', 'npm', 'pip', 'supply chain', 'third party'],
  // Getting changes out
  git: ['git', 'commit', 'branch', 'merge', 'rebase', 'pull request', 'pr', 'cherry pick', 'github', 'gitlab', 'merge conflict', 'git history', 'stash'],
  automation: ['ci', 'cd', 'pipeline', 'github actions', 'jenkins', 'circleci', 'automate', 'automatically', 'automation', 'build server', 'lint', 'quality gate', 'merge check'],
  release: ['release', 'changelog', 'release notes', 'semver', 'version bump', 'version number', 'versioning', 'release tag'],
  deployment: ['deploy', 'deployment', 'launch', 'rollout', 'rollback', 'roll back', 'go live', 'shipping', 'production', 'staging', 'gradual', 'canary', 'staged'],
  infrastructure: ['infrastructure', 'terraform', 'kubernetes', 'k8s', 'helm', 'docker', 'container', 'aws', 'azure', 'gcp', 'cloud'],
  // Thinking and writing before code
  documentation: ['document', 'documentation', 'docs', 'readme', 'write down', 'wiki', 'manual', 'docstring', 'api docs', 'written down'],
  decision: ['decision', 'chose', 'choice', 'tradeoff', 'trade off', 'adr', 'rationale', 'picked', 'why we', 'reasoning'],
  planning: ['plan', 'planning', 'roadmap', 'breakdown', 'break down', 'milestone', 'estimate', 'subtask', 'tasks', 'step by', 'steps', 'sequence'],
  specification: ['spec', 'specification', 'prd', 'requirements', 'acceptance criteria', 'feature request'],
  ideas: ['idea', 'brainstorm', 'ideate', 'concept', 'fuzzy', 'vague', 'unsure what'],
  // Working with coding agents
  agents: ['agent', 'subagent', 'assistant', 'llm', 'claude', 'codex', 'copilot', 'rules file', 'system prompt', 'ai agent'],
  parallel: ['parallel', 'concurrent', 'simultaneously', 'same time', 'at once'],
  isolation: ['isolate', 'isolation', 'worktree', 'sandbox'],
  // Other kinds of work that skills cover
  spreadsheets: ['spreadsheet', 'excel', 'xlsx', 'csv'],
  slides: ['slides', 'presentation', 'powerpoint', 'pptx', 'slide deck'],
  charts: ['chart', 'graph', 'plot', 'visualization', 'dashboard'],
  images: ['image', 'photo', 'picture', 'illustration', 'icon', 'logo'],
  motion: ['animation', 'animate', 'motion', 'transition'],
  translation: ['translate', 'translation', 'localization', 'i18n', 'internationalization', 'l10n'],
};

/**
 * Everyday words that fit almost any request. They add half their weight, and
 * they are not enough on their own.
 */
export const EVERYDAY = `
  add ask bad better big build change check create different easy edit file find fix give go good hand help idea item
  keep know let list look machine move name new open own page part put read request run save send set show small start
  stop take team tell thing think time tool turn two update way whole work write wrong
`;

/** Technical words that are hard to mistake. One of them can carry a suggestion. */
export const TECHNICAL = `
  a11y ci css csrf dockerfile e2e gdpr ccpa graphql grpc jenkins jwt k8s kubernetes lint mongodb mysql npm oauth openapi
  opentelemetry owasp playwright postgres postgresql pytest readme refactor sql tdd telemetry terraform tracing vitest wcag
  worktree xss changelog rebase subagent prd
`;
