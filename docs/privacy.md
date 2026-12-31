# Privacy

> **Draft.** The owner has not approved this text and no lawyer has read it. It describes what the code does today. Don't link to it from a store listing before the owner approves it.

DBG has no accounts, no telemetry and no ads. Nobody at the project receives anything when you use it.

| What you use | What leaves your computer |
| --- | --- |
| `scan`, `license`, `passport`, `explain`, `security`, `plan`, `check`, and the registry's `ingest` and `intake` | Requests to `api.github.com` and `raw.githubusercontent.com` for the repository you name. GitHub sees your address, and your token if you set `GITHUB_TOKEN`. |
| `apply`, `impact` and `restore` | The same requests, only for files that are not in the local cache. None with `--offline`. |
| `recommend`, `verify`, `trust`, the local catalog page and the local MCP server | Nothing |
| The preview plugin | Nothing by itself. Your coding agent handles the conversation under its own terms. |

DBG writes to the project you run it in, to its cache, to its trust file and to a registry folder that you choose. Delete them to remove all of it. The token is never written down.

## A hosted catalog

There is none. A hosted MCP server would receive search words, skill ids and version digests, together with the address of the caller. The server keeps the address in memory for up to a minute to count requests. It writes no request log unless the operator turns on `DBG_LOG`, which cuts addresses short and leaves out search words. A proxy in front of it might log more. Before one opens, this page needs the operator's name, a contact, what the proxy logs and for how long.
