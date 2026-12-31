# Runbooks

For the people who maintain this repository or run a registry. Users need [Install skills in a project](project.md).

## Run a registry

A registry is a folder on one machine. Refresh it on a schedule with cron, a systemd timer or Task Scheduler:

```sh
dbg-skills registry intake sources.json --data /srv/dbg/catalog
```

Runs don't overlap: a second one stops because the first holds the lock. Set `GITHUB_TOKEN` to a token without any scopes. It only raises the rate limit. `dbg-skills registry intake sources.json --data /srv/dbg/catalog --status` shows what is late or failing. See [Local registry](registry.md#keep-sources-up-to-date).

Agents and pages keep working from the last good data while GitHub is down. Nothing is removed because a source could not be reached.

### Back up and restore

1. Copy `ledger.jsonl` first, then the `objects` folder. In this order the copy is complete even while an ingest runs, because an object is written before the ledger names it.
2. To restore, put both in an empty folder and point `--data` at it.
3. Check it: `dbg-skills registry serve --data <folder>` replays the whole ledger, checks every object it names, and refuses a damaged copy.

In the [hosting setup](hosting.md) the catalog is the Docker volume `dbg_catalog`. Mount it read-only for the copy, and give the restored files to the user `node`.

Keep the list of sources with the backup. Without a backup, ingest again: the current versions come back, but the history before today does not.

### Something is wrong

| What you see | What to do |
| --- | --- |
| `Another process is using this registry` | Wait. If nothing is running, delete the file it names. |
| `Stored object … does not match its name` | Restore the backup. Don't edit the files: every one is checked against its hash. |
| A source fails in `--status` | Read the message. `--retry` tries again before its time. |
| A publisher wants to be left out | `dbg-skills registry withdraw <owner/name> --reason "publisher asked"`, then take it out of the source list |
| A harmful skill in the catalog | Withdraw the source, then open an issue here. If you run a [signer](trust.md), revoke the digest too: withdrawing does not reach projects that installed it. |
| The token may have leaked | Revoke it at GitHub and set a new one. DBG never stores it. |

## Make a release

Nothing here publishes. Publishing needs the owner's yes. See the [release checklist](release-checklist.md).

```sh
npm ci
npm test
npm run typecheck
npm run release:check
```

`release:check` compares the version in every manifest, builds the plugin archives and the npm package, builds them again to see that the bytes are the same, and writes `dist/release/` with the files and `SHA256SUMS`. It names the commit, and says when the folder has changes that are not committed.

To check a download: `sha256sum --check SHA256SUMS`.

### Take a release back

- **The plugin from GitHub:** revert the commit on `main` and raise the version. Hosts offer the update.
- **npm, once it is published:** `npm deprecate` with a message, then publish a fixed version. A version can't be used twice.
- **A project:** `dbg-skills revert` undoes the last change. Going back to an older `dbg-skills` works while it reads the lock's format. See [File formats](formats.md).

## Handle a security report

1. Move it out of public view. Reports come in through [GitHub's private reporting](../SECURITY.md).
2. Write a failing test with a synthetic fixture. Don't add the reporter's sample.
3. Fix it, and add the case to the [threat model](threat-model.md).
4. Say in the changelog who is affected and what to do.
