// Creates dist/npm/, the folder that becomes the npm package. Node.js does not
// run TypeScript from inside node_modules, so the package holds compiled files.
// The layout matches the repository, so paths relative to a module still work.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** Compiles into `out`, replacing what is there. */
export async function buildNpmPackage(out: string): Promise<void> {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(process.execPath, [tsc, '-p', join(ROOT, 'tsconfig.build.json'), '--outDir', join(out, 'src')], { stdio: 'inherit' });
  await chmod(join(out, 'src', 'cli.js'), 0o755);
  await cp(join(ROOT, 'src', 'registry', 'web'), join(out, 'src', 'registry', 'web'), { recursive: true });
  await cp(join(ROOT, 'demo', 'seed'), join(out, 'demo', 'seed'), { recursive: true });
  await copyFile(join(ROOT, 'docs', 'npm-readme.md'), join(out, 'README.md'));
  for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) await copyFile(join(ROOT, file), join(out, file));

  const source = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as Record<string, unknown>;
  const manifest = {
    name: source.name,
    version: source.version,
    description: 'Scan coding-agent skills at a pinned commit, and install, restore or undo them in a project.',
    license: source.license,
    // Stops `npm publish` until the owner has approved a release.
    private: true,
    type: 'module',
    bin: { 'dbg-skills': 'src/cli.js' },
    files: ['src', 'demo', 'THIRD_PARTY_NOTICES.md'],
    engines: source.engines,
  };
  await writeFile(join(out, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await buildNpmPackage(join(ROOT, 'dist', 'npm'));
  console.log('dist/npm');
}
