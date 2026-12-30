// dbg-skills trust: which signer this user believes about revoked skills.
// It reads local files only and never downloads one.

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { ScanError, toSafeError } from '../scanner/errors.ts';
import { accept, bootstrap, defaultTrustPath, readTrust, updateTrust, type TrustState } from './store.ts';

export const TRUST_USAGE = `Trust commands (for this user, not one project):
  trust init <root file> --fingerprint <sha256>
                             Trust a signer. Get the fingerprint from its owner
                             by another route than the file.
  trust update <file>        Accept a newer signed snapshot or root.
  trust status [--json]      Show the signer, the expiry dates and revocations.`;

export async function trustMain(argv: string[], now = new Date()): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { fingerprint: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  } catch {
    return usage();
  }
  const { values, positionals: [command, file, ...rest] } = parsed;
  if (values.help) {
    process.stdout.write(`${TRUST_USAGE}\n`);
    return 0;
  }
  const valid = rest.length === 0 && (command === 'init' ? file && values.fingerprint : command === 'update' ? file && !values.fingerprint : command === 'status' && !file && !values.fingerprint);
  if (!valid) return usage();
  try {
    const path = defaultTrustPath();
    let state: TrustState | null;
    if (command === 'status') {
      state = await readTrust(path);
    } else {
      const text = await readFile(file, 'utf8').catch(() => {
        throw new ScanError('not-found', 'Could not read the signed file.');
      });
      state = await updateTrust(path, (current) => {
        if (command === 'init') {
          if (current) throw new ScanError('conflict', `This user already trusts a root. To start over, delete ${path}. That also forgets every revocation.`);
          return bootstrap(text, values.fingerprint as string, now);
        }
        if (!current) throw new ScanError('not-found', 'No signer is trusted yet. Run "dbg-skills trust init" first.');
        return accept(current, text, now);
      });
    }
    process.stdout.write(values.json ? `${JSON.stringify(state, null, 2)}\n` : `${describe(state, now)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${toSafeError(error).message}\n`);
    return 1;
  }
}

function usage(): number {
  process.stderr.write(`${TRUST_USAGE}\n`);
  return 2;
}

function describe(state: TrustState | null, now: Date): string {
  if (!state) return 'No signer is trusted, so revoked skills are not recognized.';
  const expiry = (date: string) => `${now.getTime() >= Date.parse(date) ? 'expired' : 'expires'} ${date}`;
  const plain = (text: string) => text.replace(/[^\x20-\x7e]/g, '?');
  return [
    `Root version ${state.root.version}, ${expiry(state.root.expires)}.`,
    state.snapshot
      ? `Snapshot ${state.snapshot.version} from ${state.snapshot.issued}, ${expiry(state.snapshot.expires)}. Approved versions: ${state.snapshot.approved.length}.`
      : 'No snapshot was accepted under the current keys.',
    state.revoked.length === 0 ? 'No revocations.' : 'Revoked:',
    ...state.revoked.map((item) => `  ${plain(item.skill)} ${item.digest}: ${plain(item.reason)}`),
  ].join('\n');
}
