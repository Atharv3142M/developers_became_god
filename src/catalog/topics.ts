// Topics help a person browse. A topic means only that the skill's name or
// description uses one of these words. It says nothing about how good the skill
// is, and a skill that matches none has none. docs/catalog.md explains this map.

const TOPICS: Record<string, string> = {
  testing: 'test tests testing tdd qa e2e playwright vitest jest pytest coverage',
  debugging: 'debug debugging debugger bug bugs troubleshoot troubleshooting diagnose diagnosing',
  'code-review': 'review reviews reviewer reviewing reviewed lint linting linter',
  planning: 'plan plans planning roadmap spec specs specification brainstorm brainstorming requirements',
  documentation: 'document documents documentation docs readme changelog docstring docstrings',
  git: 'git github gitlab commit commits branch branches worktree worktrees',
  design: 'design designs designer figma typography css tailwind theme layout ux ui',
  frontend: 'frontend react vue svelte angular nextjs html browser webpage website',
  mobile: 'mobile ios android swift swiftui kotlin expo flutter',
  api: 'api apis sdk rest graphql openapi grpc webhook webhooks endpoint endpoints',
  databases: 'database databases sql postgres postgresql mysql sqlite redis mongodb clickhouse schema migrations',
  data: 'data dataset datasets analytics notebook pandas spark etl dashboard dashboards',
  'machine-learning': 'ml llm llms model models inference embeddings embedding training rag huggingface',
  agents: 'agent agents subagent subagents mcp prompt prompts skill skills',
  security: 'security secure vulnerability vulnerabilities audit audits auth authentication secrets fuzzing',
  cloud: 'cloud aws azure gcp cloudflare vercel serverless workers terraform kubernetes docker infrastructure',
  deployment: 'deploy deploys deploying deployment release releases ci cd pipeline pipelines',
  observability: 'monitoring observability logging logs metrics tracing traces telemetry alerts sentry opentelemetry',
  payments: 'payment payments billing checkout subscription subscriptions stripe invoice invoices',
  performance: 'performance optimize optimization optimizing profiling latency benchmark benchmarks',
  media: 'image images video videos audio speech animation animations slides presentation pdf',
};

const BY_WORD = new Map<string, string[]>();
for (const [topic, words] of Object.entries(TOPICS)) {
  for (const word of words.split(' ')) BY_WORD.set(word, [...(BY_WORD.get(word) ?? []), topic]);
}

export const TOPIC_NAMES: readonly string[] = Object.keys(TOPICS);

/** In the order of the map, so the same text always gives the same list. */
export function topicsOf(name: string, description: string | null): string[] {
  const found = new Set(`${name} ${description ?? ''}`.toLowerCase().split(/[^a-z0-9]+/).flatMap((word) => BY_WORD.get(word) ?? []));
  return TOPIC_NAMES.filter((topic) => found.has(topic));
}
