// Compares a new scan with a previous observation of the same source. Old
// records are never rewritten: the comparison only says whether the current
// pointer may advance and which artifacts are new.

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

  const before = new Map(previous.modules.map((module) => [module.id, module.digest]));
  const after = new Map(current.modules.map((module) => [module.id, module.digest]));
  const modules: ModuleChange[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const previousDigest = before.get(id) ?? null;
    const digest = after.get(id) ?? null;
    let change: ModuleChange['change'];
    if (!before.has(id)) change = 'added';
    else if (!after.has(id)) change = 'removed';
    else change = previousDigest === digest && digest !== null ? 'unchanged' : 'changed';
    modules.push({ id, change, previousDigest, digest });
  }
  modules.sort((a, b) => compareStrings(a.id, b.id));
  const known = new Set(previous.modules.map((module) => module.digest).filter((digest) => digest !== null));
  const newArtifacts = [...new Set(current.modules.map((module) => module.digest))]
    .filter((digest): digest is string => digest !== null && !known.has(digest))
    .sort(compareStrings);
  const retainedArtifacts = [...known].filter((digest): digest is string => digest !== null).sort(compareStrings);

  const notes: string[] = [];
  let pointer: Comparison['pointer'];
  let advancePointer = false;
  let requiresFreshAdmission = false;
  const sameRef = previous.revision.requestedRef === current.revision.requestedRef;
  if (previous.revision.commit === current.revision.commit) {
    pointer = 'unchanged';
    notes.push('Same commit as the previous observation. No new artifacts.');
  } else if (sameRef && current.revision.refKind === 'tag') {
    pointer = 'tag-moved';
    advancePointer = true;
    requiresFreshAdmission = true;
    notes.push(`Tag ${current.revision.requestedRef} moved. Previous records stay immutable and new bytes need fresh admission.`);
  } else if (previous.revision.committedAt === null || current.revision.committedAt === null) {
    pointer = 'uncertain-order';
    notes.push('Commit order is unknown. Re-read the current upstream ref before advancing.');
  } else if (Date.parse(current.revision.committedAt) < Date.parse(previous.revision.committedAt)) {
    pointer = 'stale';
    notes.push('This commit is older than the previous observation. The current pointer stays where it is.');
  } else {
    pointer = 'advanced';
    advancePointer = true;
  }
  if (modules.some((module) => module.change === 'changed')) {
    notes.push('Evidence recorded for a previous digest applies to that digest only.');
  }
  return { ...base, pointer, advancePointer, requiresFreshAdmission, notes, modules, newArtifacts, retainedArtifacts };
}
