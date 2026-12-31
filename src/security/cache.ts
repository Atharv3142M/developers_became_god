// Complete SkillSpector results on this computer, so an unchanged skill is not
// analyzed twice. The key holds everything that could change the result: the
// closure digest, version, options, advisory snapshot and policy version.
// Exceptions and policy are applied after a read, so they are never cached.

import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from '../fs/durable.ts';
import { sha256Hex } from '../scanner/hash.ts';
import { MAX_AGE_DAYS, POLICY_VERSION } from './policy.ts';
import type { Analysis } from './provider.ts';

const FORMAT = 'dbg.security-cache/v1';
const DAY = 86_400_000;

export class AnalysisCache {
  readonly dir: string;
  private readonly now: () => number;

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.now = now;
  }

  /** A stored result, or null when there is none, it is too old or the file was changed. */
  async get(key: unknown): Promise<Analysis | null> {
    try {
      const { digest, body } = JSON.parse(await readFile(this.path(key), 'utf8')) as { digest: string; body: string };
      if (sha256Hex(body) !== digest) return null;
      const stored = JSON.parse(body) as { format: string; key: unknown; analysis: Analysis };
      if (stored.format !== FORMAT || JSON.stringify(stored.key) !== JSON.stringify(key) || stored.analysis.state !== 'complete') return null;
      const age = this.now() - Date.parse(stored.analysis.finishedAt);
      return age >= 0 && age < MAX_AGE_DAYS * DAY ? stored.analysis : null;
    } catch {
      return null;
    }
  }

  async put(key: unknown, analysis: Analysis): Promise<void> {
    const body = JSON.stringify({ format: FORMAT, key, analysis });
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await writeFileAtomic(this.path(key), JSON.stringify({ digest: sha256Hex(body), body }), 0o600);
    } catch {
      // A result that can't be stored is still a result.
    }
  }

  private path(key: unknown): string {
    return join(this.dir, `${sha256Hex(JSON.stringify([FORMAT, POLICY_VERSION, key]))}.json`);
  }
}

export function defaultAnalysisCache(): AnalysisCache {
  return new AnalysisCache(join(process.env.DBG_CACHE_DIR || join(homedir(), '.cache', 'dbg-skills'), 'security'));
}
