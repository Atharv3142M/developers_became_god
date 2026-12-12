// Read-only selection plan: the closure of modules and files a slice install
// would need, all from the scanned commit. Nothing is written to disk.

import { ScanError } from './errors.ts';
import { compareStrings, listingDigest } from './hash.ts';
import type { ModuleRecord, PlanFile, ScanResult, SelectionPlan } from './types.ts';

function findModule(scan: ScanResult, key: string): ModuleRecord {
  const matches = scan.modules.filter((module) => module.id === key || module.path === key || module.name === key);
  if (matches.length === 0) throw new ScanError('invalid-input', `No module named ${key} at this commit.`);
  if (matches.length > 1) throw new ScanError('invalid-input', `Module name ${key} is ambiguous. Use its path.`);
  return matches[0];
}

export function planSelection(scan: ScanResult, requested: string[]): SelectionPlan {
  const selected = requested.map((key) => findModule(scan, key));
  const byId = new Map(scan.modules.map((module) => [module.id, module]));
  const included = new Map<string, string>();
  const blockers: SelectionPlan['blockers'] = [];
  const unresolved = new Set<string>();
  const queue: ModuleRecord[] = [];
  for (const module of selected) {
    if (!included.has(module.id)) {
      included.set(module.id, 'selected');
      queue.push(module);
    }
  }

  while (queue.length > 0) {
    const module = queue.shift() as ModuleRecord;
    for (const issue of module.issues) {
      blockers.push({ code: issue.code, path: issue.path, message: `${module.name}: ${issue.message}` });
    }
    for (const edge of scan.dependencies.filter((item) => item.from === module.id)) {
      if (edge.basis === 'recipe' && edge.relation === 'requires') {
        if (edge.status === 'resolved' && edge.to) {
          if (!included.has(edge.to)) {
            included.set(edge.to, `required by ${module.id}`);
            queue.push(byId.get(edge.to) as ModuleRecord);
          }
        } else if (edge.status === 'broken') {
          blockers.push({
            code: 'missing-required-sibling',
            path: module.path,
            message: `${module.name} requires ${edge.targetName}, which is not at this commit.`,
          });
        } else {
          unresolved.add(edge.id);
        }
      } else if (edge.basis === 'recipe' && edge.relation === 'conflicts') {
        if (edge.to && included.has(edge.to)) {
          blockers.push({ code: 'conflict', path: module.path, message: `${module.name} conflicts with ${edge.targetName}.` });
        }
      } else if (edge.basis === 'observed') {
        if (!(edge.to && included.has(edge.to))) unresolved.add(edge.id);
      }
    }
  }
  // An observed edge to a module that a reviewed edge later pulled in is covered.
  for (const id of [...unresolved]) {
    const edge = scan.dependencies.find((item) => item.id === id);
    if (edge?.basis === 'observed' && edge.to && included.has(edge.to)) unresolved.delete(id);
  }

  if (scan.coverage.state === 'partial') {
    const relevant = scan.coverage.gaps.filter(
      (gap) => gap.path === null || [...included.keys()].some((id) => {
        const module = byId.get(id);
        return module !== undefined && gap.path !== null && (module.path === '' || gap.path.startsWith(`${module.path}/`));
      }),
    );
    for (const gap of relevant) unresolved.add(`coverage:${gap.code}${gap.path ? `:${gap.path}` : ''}`);
  }

  const files: PlanFile[] = [];
  const seen = new Set<string>();
  const capabilities = new Set<string>();
  for (const id of included.keys()) {
    const module = byId.get(id) as ModuleRecord;
    for (const capability of module.capabilities) capabilities.add(capability);
    for (const file of [...module.files, ...module.sharedFiles]) {
      if (seen.has(file.path)) continue;
      seen.add(file.path);
      files.push({ ...file, module: module.files.includes(file) ? module.id : null });
    }
  }
  files.sort((a, b) => compareStrings(a.path, b.path));

  const packageIds = new Set([...included.keys()].map((id) => (byId.get(id) as ModuleRecord).package));
  const excludedModules = scan.modules
    .filter((module) => packageIds.has(module.package) && !included.has(module.id))
    .map((module) => ({ id: module.id, reason: 'not required by the selection' }));
  const excludedHooks = scan.hooks
    .filter((hook) => packageIds.has(hook.package))
    .map((hook) => ({
      path: hook.path,
      reason: `slice installs never include plugin hooks${hook.scope ? ` (${hook.scope})` : ''}; use the native plugin for hook behavior`,
    }));
  const excludedManifests = scan.manifests
    .filter((manifest) => packageIds.has(manifest.package))
    .map((manifest) => ({ path: manifest.path, reason: 'native plugin manifest is a separate install target' }));

  const sortedUnresolved = [...unresolved].sort(compareStrings);
  const sortedBlockers = blockers.sort(
    (a, b) => compareStrings(a.code, b.code) || compareStrings(a.path ?? '', b.path ?? '') || compareStrings(a.message, b.message),
  );
  return {
    requested: [...requested],
    status: sortedBlockers.length > 0 ? 'blocked' : sortedUnresolved.length > 0 ? 'needs-review' : 'complete',
    commit: scan.revision.commit,
    sameCommit: true,
    modules: [...included].map(([id, reason]) => ({ id, reason })).sort((a, b) => compareStrings(a.id, b.id)),
    files,
    closureDigest: listingDigest(files),
    requirements: { capabilities: [...capabilities].sort(compareStrings) },
    excluded: { modules: excludedModules, hooks: excludedHooks, manifests: excludedManifests },
    unresolved: sortedUnresolved,
    blockers: sortedBlockers,
  };
}
