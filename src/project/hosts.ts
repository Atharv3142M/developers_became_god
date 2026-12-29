// Host adapters. An adapter says where a host looks for project skills and how
// a user calls one. Putting a file there is not proof that the host loaded it.

export type HostId = 'claude-code' | 'codex';

export interface HostAdapter {
  id: HostId;
  label: string;
  /** Project-scope skills directory, relative to the project root. */
  skillsDir: string;
  /** Personal skills directory, relative to the home directory. */
  personalDir: string;
  /** Any of these in a project suggests that the host is in use. */
  markers: string[];
  invoke(skill: string): string;
  docs: string;
}

export const HOSTS: Record<HostId, HostAdapter> = {
  'claude-code': {
    id: 'claude-code',
    label: 'Claude Code',
    skillsDir: '.claude/skills',
    personalDir: '.claude/skills',
    markers: ['.claude', 'CLAUDE.md'],
    invoke: (skill) => `/${skill}`,
    docs: 'https://code.claude.com/docs/en/skills',
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    skillsDir: '.agents/skills',
    personalDir: '.agents/skills',
    markers: ['.codex', '.agents', 'AGENTS.md'],
    invoke: (skill) => `$${skill}`,
    docs: 'https://learn.chatgpt.com/docs/build-skills',
  },
};

export const HOST_IDS = Object.keys(HOSTS) as HostId[];

export function isHostId(value: unknown): value is HostId {
  return typeof value === 'string' && Object.hasOwn(HOSTS, value);
}
