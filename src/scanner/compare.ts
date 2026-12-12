// Compares a new scan with a previous observation of the same source. Old
// records are never rewritten. A pointer advances only when the scanner can
// prove it is safe; commit timestamps are not treated as proof of order.

import { ScanError } from './errors.ts';
import { compareStrings } from './hash.ts';
import { SCAN_SCHEMA_VERSION, type Comparison, type ModuleChange, type ScanResult } from './types.ts';

export function compareObservations(previous: ScanResult, current: ScanResult): Comparison {
  if (previous?.schemaVersion !== SCAN_SCHEMA_VERSION) {
    throw new ScanError('invalid-input', `Previous scan must use schema ${SCAN_SCHEMA_VERSION}.`);
  }
  const base = {
    previous: {
      commit: previous.revision.commit,
      requestedRef: previous.revision.requestedRef,
      refKind: previous.revision.refKind,
      committedAt: previous.revision.committedAt,
    },
  };
  if (previous.source.repositoryId !== current.source.repositoryId || previous.source.provider !== current.source.provider) {
    return {
      ...base,
      pointer: 'different-source',
      advancePointer: false,
      requiresFreshAdmission: false,
      notes: ['The previous scan describes a different repository. Nothing was compared.'],
      modules: [],
      newArtifacts: [],
      retainedArtifacts: [],
    };
  }

  const previousPartial = previous.coverage.state === 'partial';
  const currentPartial = current.coverage.state === 'partial';
  const notes: string[] = [];
  // Modules from two different branches or tags are not comparable: nothing is compared.
  const otherRef =
    previous.revision.qualifiedRef !== null &&
    current.revision.qualifiedRef !== null &&
    previous.revision.qualifiedRef !== current.revision.qualifiedRef;
  const modules = otherRef ? [] : compareModules(previous, current, previousPartial, currentPartial);

  const known = new Set(previous.modules.map((module) => module.digest).filter((digest): digest is string => digest !== null));
  const newArtifacts = otherRef
    ? []
    : [...new Set(current.modules.map((module) => module.digest))]
        .filter((digest): digest is string => digest !== null && !known.has(digest))
        .sort(compareStrings);
  const retainedArtifacts = otherRef ? [] : [...known].sort(compareStrings);

  if (currentPartial || previousPartial) {
    notes.push('At least one scan has partial coverage. Modules missing from a partial listing are unknown, not removed.');
  }

  let pointer: Comparison['pointer'];
  let advancePointer = false;
  let requiresFreshAdmission = false;
  const sameRef =
    previous.revision.qualifiedRef !== null &&
    current.revision.qualifiedRef !== null &&
    previous.revision.qualifiedRef === current.revision.qualifiedRef;

  if (previous.revision.refKind === 'commit' || current.revision.refKind === 'commit') {
    pointer = 'commit-pinned';
    notes.push('A commit-pinned request does not move a branch or tag pointer.');
  } else if (!sameRef) {
    pointer = 'different-ref';
    notes.push(
      `Refs differ (${previous.revision.qualifiedRef ?? 'none'} vs ${current.revision.qualifiedRef ?? 'none'}). Pointers are compared only within the same branch or tag.`,
    );
  } else if (previous.revision.commit === current.revision.commit) {
    pointer = 'unchanged';
    notes.push('Same commit as the previous observation. No new artifacts.');
  } else if (current.revision.refKind === 'tag') {
    pointer = 'tag-moved';
    requiresFreshAdmission = true;
    advancePointer = !currentPartial && !previousPartial;
    notes.push(
      `Tag ${current.revision.qualifiedRef} moved. Previous records stay immutable and new bytes need fresh admission.`,
    );
  } else {
    pointer = 'uncertain-order';
    notes.push(
      'The branch has a new commit. This scanner does not prove ancestry, so the current pointer stays put. Confirm the order with the upstream compare API before advancing.',
    );
  }
  if (advancePointer && currentPartial) notes.push('Coverage is partial, so the pointer does not advance.');

  if (modules.some((module) => module.change === 'changed')) {
    notes.push('Evidence recorded for a previous digest applies to that digest only.');
  }
  return { ...base, pointer, advancePointer, requiresFreshAdmission, notes, modules, newArtifacts, retainedArtifacts };
}

function compareModules(
  previous: ScanResult,
  current: ScanResult,
  previousPartial: boolean,
  currentPartial: boolean,
): ModuleChange[] {
  const before = new Map(previous.modules.map((module) => [module.id, module.digest]));
  const after = new Map(current.modules.map((module) => [module.id, module.digest]));
  const modules: ModuleChange[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const previousDigest = before.get(id) ?? null;
    const digest = after.get(id) ?? null;
    let change: ModuleChange['change'];
    if (before.has(id) && after.has(id)) {
      if (previousDigest === null || digest === null) change = 'unknown';
      else change = previousDigest === digest ? 'unchanged' : 'changed';
    } else if (after.has(id)) {
      change = previousPartial ? 'unknown' : 'added';
    } else {
      change = currentPartial ? 'unknown' : 'removed';
    }
    modules.push({ id, change, previousDigest, digest });
  }
  return modules.sort((a, b) => compareStrings(a.id, b.id));
}
