// Read-only selection plan: the closure of modules and files a slice install
// would need, all from the scanned commit. Nothing is written to disk.

import { ScanError } from './errors.ts';
import { compareStrings, listingDigest } from './hash.ts';
import type { DependencyRecord, ModuleRecord, PlanFile, ScanResult, SelectionPlan } from './types.ts';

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
  const requiresOf = (id: string): DependencyRecord[] =>
    scan.dependencies.filter((edge) => edge.from === id && edge.basis === 'recipe' && edge.relation === 'requires');

  // 1. Complete the required graph before checking conflicts or cycles.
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
    for (const gap of module.closureGaps) unresolved.add(`closure:${module.id}:${gap}`);
    for (const edge of requiresOf(module.id)) {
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
    }
  }
  for (const edge of scan.dependencies) {
    if (edge.basis === 'observed' && included.has(edge.from) && !(edge.to && included.has(edge.to))) unresolved.add(edge.id);
  }

  // 2. Cycles among required edges block the slice and name every member.
  const nodes = [...included.keys()];
  const graph = new Map(
    nodes.map((id) => [
      id,
      requiresOf(id)
        .filter((edge) => edge.status === 'resolved' && edge.to !== null && included.has(edge.to))
        .map((edge) => edge.to as string),
    ]),
  );
  for (const component of stronglyConnected(nodes, graph)) {
    const cyclic = component.length > 1 || (graph.get(component[0]) ?? []).includes(component[0]);
    if (!cyclic) continue;
    const names = component.map((id) => (byId.get(id) as ModuleRecord).name).sort(compareStrings);
    blockers.push({ code: 'dependency-cycle', path: null, message: `Required skills form a cycle: ${names.join(', ')}.` });
  }

  // 3. Conflicts are checked against the complete closure, in either direction.
  for (const edge of scan.dependencies) {
    if (edge.basis !== 'recipe' || edge.relation !== 'conflicts' || edge.to === null) continue;
    if (!included.has(edge.from) || !included.has(edge.to)) continue;
    const from = byId.get(edge.from) as ModuleRecord;
    const to = byId.get(edge.to) as ModuleRecord;
    blockers.push({
      code: 'conflict',
      path: from.path,
      message: `${from.name} conflicts with ${to.name}, and both are in the required closure.`,
    });
  }

  if (scan.coverage.state === 'partial') {
    const relevant = scan.coverage.gaps.filter(
      (gap) => gap.path === null || nodes.some((id) => {
        const module = byId.get(id);
        return module !== undefined && (module.path === '' || gap.path?.startsWith(`${module.path}/`) === true);
      }),
    );
    for (const gap of relevant) unresolved.add(`coverage:${gap.code}${gap.path ? `:${gap.path}` : ''}`);
  }

  const files: PlanFile[] = [];
  const seen = new Set<string>();
  const capabilities = new Set<string>();
  for (const id of nodes) {
    const module = byId.get(id) as ModuleRecord;
    for (const capability of module.capabilities) capabilities.add(capability);
    for (const file of [...module.files, ...module.sharedFiles]) {
      if (seen.has(file.path)) continue;
      seen.add(file.path);
      files.push({ ...file, module: module.files.includes(file) ? module.id : null });
    }
  }
  files.sort((a, b) => compareStrings(a.path, b.path));

  const packageIds = new Set(nodes.map((id) => (byId.get(id) as ModuleRecord).package));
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

/** Tarjan's strongly connected components. Returns every component, including singletons. */
function stronglyConnected(nodes: string[], graph: Map<string, string[]>): string[][] {
  let counter = 0;
  const indexOf = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  const visit = (node: string): void => {
    indexOf.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!indexOf.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node) as number, low.get(next) as number));
      } else if (onStack.has(next)) {
        low.set(node, Math.min(low.get(node) as number, indexOf.get(next) as number));
      }
    }
    if (low.get(node) === indexOf.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop() as string;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      components.push(component);
    }
  };
  for (const node of nodes) if (!indexOf.has(node)) visit(node);
  return components;
}
