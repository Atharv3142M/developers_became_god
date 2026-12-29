# 2. Keep the registry in files until there is a server to run

**Status:** accepted, 2026-12-29

The plan names PostgreSQL for the hosted registry. Today the registry holds three sources, runs on one machine and has no hosted deployment.

It stays file-backed: content-named objects plus an append-only ledger with one line per ingest. That gives atomic, repeatable ingestion with no service to install. Domain rules live in `store.ts` and `query.ts`, and HTTP lives in `server.ts`.

Everything is held in memory and replayed on open, so cost grows with the total size of all scans. Move to PostgreSQL when any of these becomes true:

- More than one process has to write.
- The API is served beyond one machine.
- Opening the registry or searching it is measurably too slow for the number of sources we track.

The ledger can be replayed into a database, so waiting loses no history.
