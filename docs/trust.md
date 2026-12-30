# Signed approvals and revocations

A signer you choose can tell `dbg-skills` which skill versions are approved and which are revoked. A revoked skill can't be installed again on this machine, not even from an old plan, an old lock or an undo.

**No signer publishes such a list yet, DBG included.** Whether DBG runs one, and who holds its keys, is the owner's decision. Until you trust a signer, nothing is checked and nothing is revoked.

## Commands

| Command | What it does |
| --- | --- |
| `trust init <root file> --fingerprint <sha256>` | Starts to trust a signer. Get the fingerprint from the signer by another route than the file, or it proves nothing. |
| `trust update <file>` | Accepts a newer signed snapshot or root. |
| `trust status [--json]` | Shows the expiry dates and every revocation. |

The commands read local files and never download anything. The result is kept for your user in `~/.config/dbg-skills/trust.json`. `DBG_TRUST_FILE` names another place.

## What it changes

- `plan` is blocked, and `apply`, `restore` and `revert` refuse, when the result would contain a revoked skill. `plan --remove <skill>` still works.
- `doctor` reports a revoked skill that is already installed. Nothing is deleted for you, and a session that already loaded the skill keeps it.
- If the trust file is damaged, those five commands stop. They never treat it as "nothing is revoked".
- An approval is recorded but not required. A skill that is not on the list still installs.

A revocation names a skill digest and can also name the SHA-256 of single files. Files matter because a lock from someone else could claim a false digest, and because a harmful file can be repackaged under another name.

## Formats

Both documents travel in a [DSSE](https://github.com/secure-systems-lab/dsse) envelope with Ed25519 signatures. The payload type is part of what is signed.

**Root**, `dbg.root/v1`, type `application/vnd.dbg-skills.root.v1+json`: `version`, `expires`, `keys` (raw public keys in hex, by their SHA-256) and `roles`. The roles `root` and `snapshot` each list key ids and a `threshold`, the number of different keys that must sign. The fingerprint for `trust init` is the SHA-256 of the decoded payload.

**Snapshot**, `dbg.snapshot/v1`, type `application/vnd.dbg-skills.snapshot.v1+json`: `version`, `issued`, `expires`, `approved` (`skill`, `digest`) and `revoked` (`skill`, `digest`, `files`, `reason`).

## Rules

They follow [The Update Framework](https://theupdateframework.github.io/specification/latest/) in a reduced form.

- **Versions only go up.** An older snapshot, or a different one with the same version, is refused.
- **Revocations stay.** A newer snapshot that leaves one out does not lift it. This holds offline, after everything expired and after a key change.
- **Approvals run out.** After the snapshot or the root expires, an approval counts as `approval-expired`.
- **Keys rotate one step at a time.** Root version N+1 needs enough signatures from the keys in version N and from its own. An expired root can still be replaced this way.
- **A stolen snapshot key is replaced by a new root** that lists only new snapshot keys. Snapshot versions then start again, in case the thief used up high numbers. While an old key stays listed, they do not.

## Limits

- Someone who can write to your user's files can delete the trust file. It protects against a harmful skill or a stale copy, not against someone who already controls your account.
- Expiry uses your computer's clock.
- There is no separate timestamp document, so you learn that a list is out of date only when it expires.
- A wrong or malicious revocation can be lifted only by deleting the trust file and starting again.
- If enough root keys are stolen, a new root with a new fingerprint is needed.
- `recover` finishes a change that was interrupted before you received a revocation. Run `doctor` afterwards.
- `dbg-skills` never creates or stores a private key. `signEnvelope` in `src/trust/envelope.ts` is there for tests and for a future signing process.
