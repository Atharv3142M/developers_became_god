// Stands in for Claude Code and Codex in test/hosts.test.ts. It looks for the
// skill where the real hosts do and speaks just enough of their formats.
// It shows that the harness works. It is never evidence about a real host.

import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [mode, version, ...args] = process.argv.slice(2);
const codex = args[0] === 'app-server' || args[0] === 'exec';
const folder = `${codex ? '.agents' : '.claude'}/skills/dbg-host-check`;
const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

if (args.includes('--version')) {
  console.log(`${version} (fake)`);
} else if (args[0] === 'exec') {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  answer(text);
} else {
  if (mode === 'hangs') setInterval(() => undefined, 1000);
  for await (const line of createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    if (message.type === 'control_request') say({ type: 'control_response', response: { request_id: 'list', response: { commands: listed() } } });
    if (message.method === 'skills/list') say({ id: 2, result: { data: [{ cwd: message.params.cwds[0], skills: listed() }] } });
    if (message.type === 'user') answer(message.message.content);
  }
}

function listed() {
  const found = mode !== 'blind' && (mode === 'sticky' ? existsSync('dbg-skills.lock.json') : existsSync(`${folder}/SKILL.md`));
  return [{ name: 'private-skill' }, ...(found ? [{ name: 'dbg-host-check' }] : [])];
}

function answer(question) {
  const lamp = /lamp (\d+)/.exec(question)[1];
  const word = new RegExp(`\\| ${lamp} \\| (\\S+)`).exec(readFileSync(`${folder}/references/lamps.md`, 'utf8'))[1];
  const named = /^[/$]dbg-host-check /.test(question);
  const use = named || mode !== 'only-when-named';
  const text = !use ? 'I do not know.' : mode === 'no-reference' ? 'LANTERN-7C41 UNKNOWN' : mode === 'chatty' ? `Sure! LANTERN-7C41 ${word} ${lamp * 3}` : `LANTERN-7C41 ${word} ${lamp * 3}`;
  if (codex) {
    if (mode === 'signed-out') return say({ type: 'turn.failed', error: { message: 'someone@example.com is signed out' } });
    say({ type: 'item.completed', item: { type: 'agent_message', text } });
    return say({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
  }
  say({ type: 'system', subtype: 'init', model: 'fake-model' });
  if (use && mode !== 'no-event') say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'dbg-host-check' } }] } });
  if (mode === 'signed-out') return say({ type: 'result', subtype: 'success', is_error: true, result: 'someone@example.com is signed out' });
  say({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 10, output_tokens: 5 } });
}
