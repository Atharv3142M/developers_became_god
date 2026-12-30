# 4. Sign approvals and revocations with a reduced TUF

**Status:** accepted, 2026-12-29. Running a signer is still the owner's decision.

A revocation is only useful if an attacker can't undo it by replaying an older list, and if a stolen key can be replaced.

**Standard parts.** The envelope is DSSE, the signatures are Ed25519 from Node's crypto module, and the rotation and version rules come from The Update Framework. A full TUF client would add a runtime dependency and four document types for a list that nobody publishes yet. If DBG later distributes files, use a maintained TUF client and replace this.

**Local files only.** Fetching is left out, so a list can't make `dbg-skills` contact an address.

**Revocations only accumulate.** A mistake is then hard to take back, but a stolen snapshot key can't quietly lift a revocation. The cost of the other choice is higher.

**Files as well as digests.** The digest in a lock is a claim by whoever wrote the lock. File hashes are checked against the real bytes before anything is written.
