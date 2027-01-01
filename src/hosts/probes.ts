// What to send to each host, and how to read its answer. Nothing here starts a
// process, so the reading can be tested without a host.
//
// The listing asks the host which skills it found. It sends no prompt, so no
// model is called and no account is needed.

import type { HostId } from '../project/hosts.ts';

export interface HostCommand {
  args: string[];
  /** Lines for stdin. Prompts go here too, so no shell ever sees them. */
  input: string;
  /** True once the output holds the answer. Then stdin is closed. */
  done(output: string): boolean;
}

/** What a host said about itself after a model run. */
export interface HostRun {
  /** Why there is no usable answer, or null. */
  error: string | null;
  text: string;
  /** Skills the host reports as started. Null when it reports no such thing. */
  skills: string[] | null;
  model: string | null;
  tokens: { input: number; output: number } | null;
}

export interface HostProbe {
  list(cwd: string): HostCommand;
  /** Names of the skills the host found, or null when the answer can't be read. */
  readList(output: string): string[] | null;
  /** budgetUsd caps the Claude Code run; Codex has no such flag and ignores it. */
  run(prompt: string, model: string | null, budgetUsd: number): HostCommand;
  readRun(output: string): HostRun;
  permissions: { mode: string; tools: string[] };
}

type Json = Record<string, any>;

/** The JSON objects among the lines of an output. Other lines are notices. */
export function jsonLines(output: string): Json[] {
  return output.split('\n').flatMap((line) => {
    if (!line.startsWith('{')) return [];
    try {
      return [JSON.parse(line) as Json];
    } catch {
      return [];
    }
  });
}

const lines = (...messages: Json[]): string => messages.map((message) => `${JSON.stringify(message)}\n`).join('');
const names = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.map((item) => item?.name).filter((name) => typeof name === 'string') : null;
const count = (...values: unknown[]): number =>
  values.reduce<number>((sum, value) => sum + (Number.isSafeInteger(value) ? (value as number) : 0), 0);

// Only project settings are read, so personal skills, hooks and MCP servers stay out.
const CLAUDE = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--setting-sources',
  'project',
  '--strict-mcp-config',
];
const isListing = (item: Json) => item.type === 'control_response' && item.response?.request_id === 'list';

const claude: HostProbe = {
  permissions: { mode: 'dontAsk', tools: ['Skill', 'Read'] },
  list: () => ({
    args: CLAUDE,
    input: lines({ type: 'control_request', request_id: 'list', request: { subtype: 'initialize' } }),
    done: (output) => jsonLines(output).some(isListing),
  }),
  readList: (output) => names(jsonLines(output).find(isListing)?.response?.response?.commands),
  run: (prompt, model, budgetUsd) => ({
    args: [
      ...CLAUDE,
      '--tools',
      'Skill,Read',
      '--allowedTools',
      'Skill,Read',
      '--permission-mode',
      'dontAsk',
      '--max-budget-usd',
      String(budgetUsd),
      ...(model ? ['--model', model] : []),
    ],
    input: lines({
      type: 'user',
      session_id: '',
      parent_tool_use_id: null,
      message: { role: 'user', content: prompt },
    }),
    done: (output) => jsonLines(output).some((item) => item.type === 'result'),
  }),
  readRun: (output) => {
    const items = jsonLines(output);
    const result = items.find((item) => item.type === 'result');
    const calls = items
      .filter((item) => item.type === 'assistant')
      .flatMap((item) => (Array.isArray(item.message?.content) ? item.message.content : []))
      .filter((part) => part?.type === 'tool_use' && part.name === 'Skill');
    const text = typeof result?.result === 'string' ? result.result : '';
    const { usage } = result ?? {};
    const model = items.find((item) => item.type === 'system' && item.subtype === 'init')?.model;
    return {
      error: !result
        ? 'The host ended without a result.'
        : result.is_error || result.subtype !== 'success'
          ? text || String(result.subtype)
          : null,
      text,
      skills: calls.map((part) => String(part.input?.skill ?? '')),
      model: typeof model === 'string' ? model : null,
      tokens: usage
        ? {
            input: count(usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens),
            output: count(usage.output_tokens),
          }
        : null,
    };
  },
};

const codex: HostProbe = {
  permissions: { mode: 'read-only sandbox, no approvals', tools: ['shell'] },
  list: (cwd) => ({
    args: ['app-server'],
    input: lines(
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'dbg-host-conformance', version: '1' } } },
      { method: 'initialized' },
      { id: 2, method: 'skills/list', params: { cwds: [cwd] } },
    ),
    done: (output) => jsonLines(output).some((item) => item.id === 2),
  }),
  readList: (output) => {
    const folders = jsonLines(output).find((item) => item.id === 2)?.result?.data;
    return Array.isArray(folders) && folders.length > 0
      ? folders.flatMap((folder) => names(folder?.skills?.filter((skill: Json) => skill?.enabled !== false)) ?? [])
      : null;
  },
  run: (prompt, model) => ({
    args: [
      'exec',
      '--json',
      '--ephemeral',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      ...(model ? ['--model', model] : []),
      '-',
    ],
    input: prompt,
    done: () => true,
  }),
  readRun: (output) => {
    const items = jsonLines(output);
    const failed = items.find((item) => item.type === 'turn.failed' || item.type === 'error');
    const turn = items.findLast((item) => item.type === 'turn.completed');
    const text = items.filter((item) => item.type === 'item.completed' && item.item?.type === 'agent_message').at(-1)
      ?.item.text;
    return {
      error: turn ? null : String(failed?.error?.message ?? failed?.message ?? 'The host ended without a result.'),
      text: typeof text === 'string' ? text : '',
      // Codex reads SKILL.md like any file and reports no separate event.
      skills: null,
      model: null,
      tokens: turn?.usage ? { input: count(turn.usage.input_tokens), output: count(turn.usage.output_tokens) } : null,
    };
  },
};

export const PROBES: Record<HostId, HostProbe> = { 'claude-code': claude, codex };
