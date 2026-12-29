import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { main } from '../src/cli.ts';
import { ContentStore } from '../src/project/content.ts';
import { readLock } from '../src/project/lock.ts';
import { planChange } from '../src/project/plan.ts';
import { doctor } from '../src/project/status.ts';
import { applyPlan, restore, revert } from '../src/project/transaction.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { sha256Hex } from '../src/scanner/hash.ts';
import { keyId, publicKeyHex, signEnvelope, verifyEnvelope } from '../src/trust/envelope.ts';
import { accept, bootstrap, readTrust, revocationOf, ROOT_TYPE, SNAPSHOT_TYPE, standingOf, updateTrust, type RootDocument, type SnapshotDocument, type TrustState } from '../src/trust/store.ts';

const base = await mkdtemp(join(tmpdir(), 'dbg-trust-'));
after(() => rm(base, { recursive: true, force: true }));

// Keys exist only while the tests run.
const key = () => generateKeyPairSync('ed25519');
type Key = ReturnType<typeof key>;
const hex = (item: Key) => publicKeyHex(item.publicKey);
const [rootA, rootB, rootC, snapA, snapB, stranger] = Array.from({ length: 6 }, key);
const NOW = new Date('2027-01-10T00:00:00Z');
const LATER = new Date('2027-03-01T00:00:00Z');
const D1 = `sha256:${'1'.repeat(64)}`;
const D2 = `sha256:${'2'.repeat(64)}`;

function rootText(version: number, roles: { root: Key[]; snapshot: Key[]; threshold?: number }, signers: Key[], extra: Partial<RootDocument> = {}): string {
  const document: RootDocument = {
    schemaVersion: 'dbg.root/v1', version, expires: '2027-06-01T00:00:00Z',
    keys: Object.fromEntries([...roles.root, ...roles.snapshot].map((item) => [keyId(hex(item)), hex(item)])),
    roles: {
      root: { keys: roles.root.map((item) => keyId(hex(item))), threshold: roles.threshold ?? 1 },
      snapshot: { keys: roles.snapshot.map((item) => keyId(hex(item))), threshold: 1 },
    },
    ...extra,
  };
  return JSON.stringify(signEnvelope(ROOT_TYPE, JSON.stringify(document), signers));
}
function snapshotText(version: number, signers: Key[], extra: Partial<SnapshotDocument> = {}): string {
  const document: SnapshotDocument = { schemaVersion: 'dbg.snapshot/v1', version, issued: '2027-01-01T00:00:00Z', expires: '2027-02-01T00:00:00Z', approved: [], revoked: [], ...extra };
  return JSON.stringify(signEnvelope(SNAPSHOT_TYPE, JSON.stringify(document), signers));
}
const fingerprint = (text: string) => sha256Hex(Buffer.from(JSON.parse(text).payload, 'base64'));
const revoke = (digest: string, files: string[] = []) => ({ skill: 'github:1:skills/x', digest, files, reason: 'Steals tokens' });
const start = (roles = { root: [rootA, rootB], snapshot: [snapA], threshold: 2 }): TrustState => {
  const text = rootText(1, roles, roles.root);
  return bootstrap(text, fingerprint(text), NOW);
};

test('signatures use the DSSE encoding, and count once per trusted key', () => {
  const envelope = signEnvelope('t', 'hello', [rootA]);
  const trust = (keys: Key[], threshold: number) => ({ keys: keys.map(hex), threshold });
  assert.equal(Buffer.from(verifyEnvelope(envelope, trust([rootA], 1))).toString(), 'hello');
  const twice = { ...envelope, signatures: [envelope.signatures[0], { ...envelope.signatures[0], keyid: keyId(hex(rootB)) }] };
  assert.throws(() => verifyEnvelope(twice, trust([rootA, rootB], 2)), /Only 1 of the 2/);
  assert.throws(() => verifyEnvelope({ ...envelope, payloadType: 'u' }, trust([rootA], 1)), /Only 0/);
  assert.throws(() => verifyEnvelope({ ...envelope, payload: Buffer.from('hellp').toString('base64') }, trust([rootA], 1)), /Only 0/);
  assert.throws(() => verifyEnvelope(envelope, trust([stranger], 1)), /Only 0/);
  // The exact bytes that the DSSE specification gives for this type and body.
  const example = sign(null, Buffer.from('DSSEv1 29 http://example.com/HelloWorld 11 hello world'), rootA.privateKey).toString('base64');
  assert.ok(verifyEnvelope({ payloadType: 'http://example.com/HelloWorld', payload: 'aGVsbG8gd29ybGQ=', signatures: [{ sig: example }] }, trust([rootA], 1)));
  const urlSafe = envelope.signatures[0].sig.replaceAll('+', '-').replaceAll('/', '_');
  assert.ok(verifyEnvelope({ ...envelope, signatures: [{ sig: urlSafe }] }, trust([rootA], 1)));
});

test('a first root needs the right fingerprint, enough signatures and a future expiry', () => {
  const roles = { root: [rootA, rootB], snapshot: [snapA], threshold: 2 };
  const good = rootText(1, roles, [rootA, rootB]);
  assert.equal(bootstrap(good, `sha256:${fingerprint(good)}`, NOW).root.version, 1);
  assert.throws(() => bootstrap(good, '0'.repeat(64), NOW), /fingerprint/);
  const half = rootText(1, roles, [rootA]);
  assert.throws(() => bootstrap(half, fingerprint(half), NOW), /Only 1 of the 2/);
  assert.throws(() => bootstrap(good, fingerprint(good), new Date('2028-01-01T00:00:00Z')), /expired/);
  const wrongId = rootText(1, roles, [rootA, rootB], { keys: { [keyId(hex(rootA))]: hex(rootB) } });
  assert.throws(() => bootstrap(wrongId, fingerprint(wrongId), NOW), /not a valid/);
});

test('an older or altered snapshot cannot undo a newer revocation', () => {
  const approved = [{ skill: 'github:1:skills/x', digest: D1 }];
  const first = snapshotText(1, [snapA], { approved });
  let state = accept(start(), first, NOW);
  assert.equal(standingOf(state, 'github:1:skills/x', D1, NOW), 'approved');
  assert.equal(standingOf(state, 'github:2:skills/x', D1, NOW), 'not-listed', 'approval names one source');

  state = accept(state, snapshotText(2, [snapA], { revoked: [revoke(D1)] }), NOW);
  assert.equal(standingOf(state, 'github:1:skills/x', D1, NOW), 'revoked');
  assert.throws(() => accept(state, first, NOW), /older/);
  assert.throws(() => accept(state, snapshotText(2, [snapA], { approved }), NOW), /differs/);
  assert.throws(() => accept(state, snapshotText(3, [stranger], { approved }), NOW), /Only 0/);
  assert.throws(() => accept(state, snapshotText(3, [snapA], { expires: '2027-01-05T00:00:00Z' }), NOW), /expired/);

  state = accept(state, snapshotText(3, [snapA], { approved }), NOW);
  assert.equal(standingOf(state, 'github:1:skills/x', D1, NOW), 'revoked', 'a newer snapshot that leaves it out does not lift it either');
});

test('offline, approvals run out and revocations stay', () => {
  const state = accept(start(), snapshotText(1, [snapA], { approved: [{ skill: 's', digest: D2 }], revoked: [revoke(D1)] }), NOW);
  assert.equal(standingOf(state, 's', D2, LATER), 'approval-expired');
  assert.equal(revocationOf(state, D1, [])?.reason, 'Steals tokens');
});

test('keys rotate only with the old and the new signers, one version at a time', () => {
  const state = accept(start(), snapshotText(900, [snapA], { revoked: [revoke(D1)] }), NOW);
  const next = { root: [rootB, rootC], snapshot: [snapB], threshold: 2 };
  assert.throws(() => accept(state, rootText(2, next, [rootB, rootC]), NOW), /Only 1 of the 2/, 'the old keys must agree');
  assert.throws(() => accept(state, rootText(2, next, [rootA, rootB]), NOW), /Only 1 of the 2/, 'the new keys must agree');
  assert.throws(() => accept(state, rootText(3, next, [rootA, rootB, rootC]), NOW), /one by one/);

  const rotated = accept(state, rootText(2, next, [rootA, rootB, rootC]), NOW);
  assert.throws(() => accept(rotated, snapshotText(901, [snapA]), NOW), /Only 0/, 'a stolen old key is worthless');
  assert.equal(accept(rotated, snapshotText(1, [snapB]), NOW).snapshot?.version, 1, 'counting starts again after a stolen key used up high versions');
  assert.equal(revocationOf(rotated, D1, [])?.digest, D1, 'revocations survive a rotation');

  const kept = accept(state, rootText(2, { ...next, snapshot: [snapA, snapB] }, [rootA, rootB, rootC]), NOW);
  assert.throws(() => accept(kept, snapshotText(5, [snapA]), NOW), /older/, 'while an old key stays, old snapshots stay out');
});

test('an expired root stops new snapshots but can still be replaced', () => {
  const roles = { root: [rootA], snapshot: [snapA] };
  const text = rootText(1, roles, [rootA], { expires: '2027-02-01T00:00:00Z' });
  const state = bootstrap(text, fingerprint(text), NOW);
  assert.throws(() => accept(state, snapshotText(1, [snapA], { expires: '2027-05-01T00:00:00Z' }), LATER), /root expired/);
  assert.equal(accept(state, rootText(2, roles, [rootA]), LATER).root.version, 2);
});

test('malformed documents are refused even when they are signed', () => {
  const state = start();
  for (const extra of [{ version: 0 }, { version: 1.5 }, { expires: 'never' }, { approved: [{ skill: 's', digest: 'x' }] }, { revoked: [{ skill: 's', digest: D1, files: [['a']], reason: 'r' }] }, { revoked: null }]) {
    assert.throws(() => accept(state, snapshotText(1, [snapA], extra as never), NOW), /not a valid|malformed/, JSON.stringify(extra));
  }
  for (const text of ['', 'null', '{}', '{"payloadType":"x","payload":"","signatures":[null]}']) assert.throws(() => accept(state, text, NOW), /JSON|envelope/);
  assert.throws(() => accept(state, JSON.stringify(signEnvelope('other', '{}', [snapA])), NOW), /neither/);
});

test('a revoked skill cannot be planned, applied, restored or brought back by an undo', async () => {
  const skill = (body: string) => textBytes(`---\nname: tool\ndescription: A test skill.\n---\n${body}\n`);
  const provider = new FixtureProvider({ id: 5, fullName: 'fixture/tool' });
  const bad = provider.addCommit({ files: new Map([['skills/tool/SKILL.md', skill('bad')]]), committedAt: '2026-12-01T00:00:00Z' });
  const good = provider.addCommit({ files: new Map([['skills/tool/SKILL.md', skill('good')]]), committedAt: '2026-12-02T00:00:00Z', parents: [bad] });
  provider.setTag('v1', bad);
  provider.setTag('v2', good);
  const root = join(base, 'project');
  await mkdir(root);
  await writeFile(join(root, 'dbg-skills.json'), JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['claude-code'], allowPrivileged: false }));
  const context = { root, cache: new ContentStore(join(base, 'cache')), provider };
  const change = (ref: string) => ({ kind: 'add' as const, repository: 'fixture/tool', ref, skills: ['tool'] });
  const oldPlan = await planChange(context, change('v1'));
  await applyPlan(context, oldPlan);
  const lock = (await readLock(root)).lock!;
  const digest = lock.sources[0].skills[0].digest;

  const byDigest = accept(start(), snapshotText(1, [snapA], { revoked: [revoke(digest)] }), NOW);
  const byFile = accept(start(), snapshotText(1, [snapA], { revoked: [revoke(D2, [lock.files[0].sha256])] }), NOW);
  for (const trust of [byDigest, byFile]) {
    const plan = await planChange({ ...context, trust }, change('v1'));
    assert.deepEqual([plan.status, plan.blockers.map((item) => item.code)], ['blocked', ['revoked']]);
    await assert.rejects(applyPlan({ ...context, trust }, oldPlan), /was revoked: Steals tokens/);
    await assert.rejects(restore({ ...context, trust }), /was revoked/);
    assert.ok((await doctor(root, trust)).problems.some((item) => item.code === 'revoked'));
  }
  await applyPlan({ ...context, trust: byDigest }, await planChange({ ...context, trust: byDigest }, change('v2')));
  await assert.rejects(revert({ ...context, trust: byDigest }), /was revoked/);
  await assert.rejects(revert({ ...context, trust: byDigest }, { dryRun: true }), /was revoked/);
  assert.match(await readFile(join(root, '.claude/skills/tool/SKILL.md'), 'utf8'), /good/);
  await applyPlan({ ...context, trust: byDigest }, await planChange({ ...context, trust: byDigest }, { kind: 'remove', skills: ['tool'] }));
});

test('the trust file is checked when it is read, and an update that fails changes nothing', async () => {
  const path = join(base, 'state', 'trust.json');
  assert.equal(await readTrust(path), null);
  await updateTrust(path, () => start());
  await updateTrust(path, (state) => accept(state as TrustState, snapshotText(2, [snapA], { revoked: [revoke(D1)] }), NOW));
  const before = await readFile(path, 'utf8');
  await assert.rejects(updateTrust(path, (state) => accept(state as TrustState, snapshotText(1, [snapA]), NOW)), /older/);
  assert.equal(await readFile(path, 'utf8'), before);
  assert.equal((await readTrust(path))?.revoked.length, 1);
  for (const damaged of ['', '{}', before.replace('"revoked": [', '"revoked": [null,'), before.replace('dbg.trust/v1', 'dbg.trust/v2')]) {
    await writeFile(path, damaged);
    await assert.rejects(readTrust(path), /damaged/);
  }
});

test('the trust commands work end to end, and a damaged file stops an install', async () => {
  const saved = process.env.DBG_TRUST_FILE;
  process.env.DBG_TRUST_FILE = join(base, 'cli', 'trust.json');
  try {
    const roles = { root: [rootA], snapshot: [snapA] };
    const far = { expires: '2999-01-01T00:00:00Z' };
    const rootFile = join(base, 'root.json');
    const snapshotFile = join(base, 'snapshot.json');
    const text = rootText(1, roles, [rootA], far);
    await writeFile(rootFile, text);
    await writeFile(snapshotFile, snapshotText(1, [snapA], { ...far, revoked: [revoke(D1)] }));
    assert.equal(await main(['trust', 'status']), 0);
    assert.equal(await main(['trust', 'update', snapshotFile]), 1, 'no signer yet');
    assert.equal(await main(['trust', 'init', rootFile]), 2, 'a fingerprint is required');
    assert.equal(await main(['trust', 'init', rootFile, '--fingerprint', fingerprint(text)]), 0);
    assert.equal(await main(['trust', 'init', rootFile, '--fingerprint', fingerprint(text)]), 1, 'never replaced silently');
    assert.equal(await main(['trust', 'update', snapshotFile]), 0);
    assert.equal((await readTrust())?.revoked[0].digest, D1);
    await writeFile(process.env.DBG_TRUST_FILE, 'x');
    const root = join(base, 'project-damaged');
    await mkdir(root);
    assert.equal(await main(['restore', '--project', root]), 1);
    assert.equal(await main(['list', '--project', root]), 0, 'reading still works');
  } finally {
    if (saved === undefined) delete process.env.DBG_TRUST_FILE;
    else process.env.DBG_TRUST_FILE = saved;
  }
});
