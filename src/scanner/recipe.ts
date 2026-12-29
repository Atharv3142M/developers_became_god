import { ScanError } from './errors.ts';
import { RECIPE_SCHEMA_VERSION, type Recipe } from './types.ts';

const EDGE_TYPES = new Set(['requires', 'recommends', 'conflicts']);

/** Checks the shape of a reviewed pack recipe before it is applied. */
export function validateRecipe(value: unknown): Recipe {
  const fail = (message: string): never => {
    throw new ScanError('invalid-input', `Recipe is invalid: ${message}`);
  };
  if (typeof value !== 'object' || value === null) fail('expected an object.');
  const recipe = value as Recipe;
  if (recipe.schemaVersion !== RECIPE_SCHEMA_VERSION) fail(`schemaVersion must be ${RECIPE_SCHEMA_VERSION}.`);
  if (typeof recipe.id !== 'string' || recipe.id === '') fail('id is required.');
  if (typeof recipe.reviewedBy !== 'string' || recipe.reviewedBy === '') fail('reviewedBy is required.');
  if (typeof recipe.source !== 'object' || recipe.source === null) fail('source is required.');
  if (recipe.source.repositoryId === undefined && recipe.source.alias === undefined) fail('source needs repositoryId or alias.');
  if (!Array.isArray(recipe.edges)) fail('edges must be an array.');
  for (const edge of recipe.edges) {
    if (typeof edge.from !== 'string' || typeof edge.to !== 'string') fail('each edge needs from and to.');
    if (!EDGE_TYPES.has(edge.type)) fail(`edge type ${String(edge.type)} is not supported.`);
    if (edge.scope !== 'same-commit') fail('only same-commit edges are supported.');
  }
  const digests = recipe.reviewedDigests;
  if (digests !== undefined) {
    if (typeof digests !== 'object' || digests === null || Array.isArray(digests)) fail('reviewedDigests must map module paths to digests.');
    for (const [path, digest] of Object.entries(digests)) if (!/^sha256:[0-9a-f]{64}$/.test(digest)) fail(`the reviewed digest of ${path} must be sha256:<64 hex digits>.`);
    for (const path of [...recipe.edges.map((edge) => edge.from), ...Object.keys(recipe.capabilities ?? {})]) {
      if (!Object.hasOwn(digests, path)) fail(`reviewedDigests has no entry for ${path}. Use module paths.`);
    }
  }
  return recipe;
}

/** True when the recipe was reviewed for a different version of this module, so its rules prove nothing here. */
export function isOutdated(recipe: Recipe, module: { path: string; digest: string | null }): boolean {
  const reviewed = recipe.reviewedDigests;
  return reviewed !== undefined && Object.hasOwn(reviewed, module.path) && reviewed[module.path] !== module.digest;
}
