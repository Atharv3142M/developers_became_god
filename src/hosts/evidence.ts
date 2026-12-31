// dbg.host-evidence/v1: what a real host was seen to do with one exact skill.
// Files on disk are never evidence for a check. A check passes or fails only on
// output of the host itself. Everything else is `not-tested`, with the reason.

import { HOST_IDS, type HostId } from '../project/hosts.ts';
import { ScanError } from '../scanner/errors.ts';

export const HOST_EVIDENCE_SCHEMA_VERSION = 'dbg.host-evidence/v1';

export const HOST_CHECKS = ['discovery', 'explicitInvocation', 'implicitActivation', 'resourceLoading', 'outputCorrectness', 'uninstall'] as const;
export type HostCheckId = (typeof HOST_CHECKS)[number];

/** Host output that a check rests on. */
export interface HostProof {
  /** The host's arguments, without its path. */
  command: string[];
  exitCode: number | null;
  /** SHA-256 of everything the host printed to stdout. */
  outputSha256: string;
  /** The part that decided the check, shortened. */
  excerpt: string;
  seconds: number;
  /** Null when the host reported none, or no model was called. */
  tokens: { input: number; output: number } | null;
}

export interface HostCheck {
  state: 'pass' | 'fail' | 'not-tested';
  reason: string;
  /** Null exactly when the check was not tested. */
  proof: HostProof | null;
}

export interface HostEvidence {
  schemaVersion: typeof HOST_EVIDENCE_SCHEMA_VERSION;
  recordedAt: string;
  runner: { name: string; version: string; node: string };
  host: { id: HostId; version: string };
  os: { platform: string; release: string; arch: string };
  /** `digest` covers one skill. `closureDigest` covers every file that was installed with it. */
  skill: { name: string; repository: string; commit: string; digest: string; closureDigest: string };
  artifact: { kind: 'project-skill'; path: string; lockSha256: string; files: number };
  configuration: {
    /** Home and configuration folder of the model runs. The listing always uses a temporary one. */
    home: 'temporary' | 'user';
    /** Null when no model ran, or the host did not name it. */
    model: string | null;
  };
  /** What the model runs were allowed to do. Null when there were none. */
  permissions: { mode: string; tools: string[] } | null;
  /** Checks that need no running host. They say nothing about the checks below. */
  static: { filesMatchLock: boolean; pluginValidation: { command: string[]; exitCode: number | null } | null };
  checks: Record<HostCheckId, HostCheck>;
}

export function notTested(reason: string): HostCheck {
  return { state: 'not-tested', reason, proof: null };
}

/** Refuses evidence that claims more than it shows. */
export function validateHostEvidence(value: unknown): HostEvidence {
  const fail = (message: string): never => {
    throw new ScanError('invalid-input', `The host evidence is invalid: ${message}`);
  };
  const item = value as HostEvidence;
  if (item?.schemaVersion !== HOST_EVIDENCE_SCHEMA_VERSION) fail(`schemaVersion must be ${HOST_EVIDENCE_SCHEMA_VERSION}.`);
  const text = (field: unknown) => typeof field === 'string' && field !== '';
  if (typeof item.recordedAt !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(item.recordedAt) || Number.isNaN(Date.parse(item.recordedAt))) fail('recordedAt must be a date.');
  if (![item.runner?.name, item.runner?.version, item.runner?.node].every(text)) fail('runner is incomplete.');
  if (!HOST_IDS.includes(item.host?.id) || !text(item.host.version)) fail('host needs a known id and a version.');
  if (![item.os?.platform, item.os?.release, item.os?.arch].every(text)) fail('os is incomplete.');
  if (!text(item.skill?.name) || !text(item.skill.repository) || !matches(/^[0-9a-f]{40}$/, item.skill.commit)) fail('skill is incomplete.');
  if (![item.skill.digest, item.skill.closureDigest].every((digest) => matches(/^sha256:[0-9a-f]{64}$/, digest))) fail('skill needs both digests.');
  if (item.artifact?.kind !== 'project-skill' || !text(item.artifact.path) || !matches(/^[0-9a-f]{64}$/, item.artifact.lockSha256) || !Number.isSafeInteger(item.artifact.files)) fail('artifact is incomplete.');
  if (!['temporary', 'user'].includes(item.configuration?.home) || !(item.configuration.model === null || text(item.configuration.model))) fail('configuration is incomplete.');
  if (item.permissions !== null && !(text(item.permissions?.mode) && Array.isArray(item.permissions.tools))) fail('permissions are incomplete.');
  const plugin = item.static?.pluginValidation;
  if (typeof item.static?.filesMatchLock !== 'boolean' || plugin === undefined || (plugin !== null && !(Array.isArray(plugin.command) && isExit(plugin.exitCode)))) fail('static is incomplete.');

  if (typeof item.checks !== 'object' || item.checks === null || Object.keys(item.checks).sort().join() !== [...HOST_CHECKS].sort().join()) fail(`checks must be exactly ${HOST_CHECKS.join(', ')}.`);
  for (const id of HOST_CHECKS) {
    const { state, reason, proof } = item.checks[id] ?? {};
    if (!['pass', 'fail', 'not-tested'].includes(state) || !text(reason)) fail(`${id} needs a state and a reason.`);
    if (state === 'not-tested') {
      if (proof !== null) fail(`${id} was not tested, so it cannot have proof.`);
      continue;
    }
    if (!proof || !Array.isArray(proof.command) || !proof.command.every(text) || !isExit(proof.exitCode) || !matches(/^[0-9a-f]{64}$/, proof.outputSha256) || typeof proof.excerpt !== 'string' || typeof proof.seconds !== 'number') {
      return fail(`${id} is "${state}" without output of the host to show for it.`);
    }
    if (proof.tokens !== null && !(Number.isSafeInteger(proof.tokens?.input) && Number.isSafeInteger(proof.tokens.output))) fail(`${id} has malformed token counts.`);
  }
  const passed = (id: HostCheckId) => item.checks[id].state === 'pass';
  if (passed('uninstall') && !passed('discovery')) fail('uninstall can only pass after the host had found the skill.');
  for (const id of ['resourceLoading', 'outputCorrectness'] as const) {
    if (passed(id) && !passed('explicitInvocation') && !passed('implicitActivation')) fail(`${id} can only pass when the skill ran.`);
  }
  return item;
}

/** Why evidence no longer applies. Empty when it covers exactly this host version and these bytes. */
export function staleReasons(evidence: HostEvidence, now: { host: { id: string; version: string }; digest: string; closureDigest: string }): string[] {
  const reasons: string[] = [];
  if (evidence.host.id !== now.host.id) reasons.push(`It was recorded for ${evidence.host.id}, not ${now.host.id}.`);
  else if (evidence.host.version !== now.host.version) reasons.push(`It was recorded with version ${evidence.host.version}, and the host is now ${now.host.version}.`);
  if (evidence.skill.digest !== now.digest) reasons.push('The skill changed.');
  if (evidence.skill.closureDigest !== now.closureDigest) reasons.push('The files installed with the skill changed.');
  return reasons;
}

export function describeHostEvidence(evidence: HostEvidence): string {
  const { host, os, skill, configuration } = evidence;
  return [
    `${host.id} ${host.version} on ${os.platform} ${os.release} ${os.arch}`,
    `skill ${skill.name} ${skill.digest}`,
    ...(configuration.model ? [`model ${configuration.model}`] : []),
    ...HOST_CHECKS.map((id) => `${evidence.checks[id].state.padEnd(10)} ${id}: ${evidence.checks[id].reason}`),
  ].join('\n');
}

function matches(pattern: RegExp, value: unknown): boolean {
  return typeof value === 'string' && pattern.test(value);
}

function isExit(value: unknown): boolean {
  return value === null || Number.isSafeInteger(value);
}
