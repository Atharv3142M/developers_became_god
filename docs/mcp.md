# MCP server

`dbg-skills mcp` lets a coding agent look things up in your [local catalog](registry.md). It is a read-only [Model Context Protocol](https://modelcontextprotocol.io/specification/2026-07-28) server that a host starts on your machine and talks to over stdin and stdout.

Over stdio it uses no network. It can't install, run or change anything, and it doesn't return the text of a skill.

## Set it up

Make a catalog first, with `dbg-skills registry demo --no-serve --data <folder>` or your own [source list](registry.md#keep-sources-up-to-date). Then add the server, with full paths. There is no published package yet, so these commands run it from a clone.

Claude Code:

```sh
claude mcp add dbg-skills -- node /path/to/developers_became_god/src/cli.ts mcp --data /path/to/catalog
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.dbg-skills]
command = "node"
args = ["/path/to/developers_became_god/src/cli.ts", "mcp", "--data", "/path/to/catalog"]
```

## Tools

| Tool | Answers |
| --- | --- |
| `search_skills` | Which skills match one or two keywords |
| `get_skill_version` | Source, commit, digest, license evidence, files, reviews and recorded versions of a skill |
| `compare_versions` | What differs between two recorded versions |
| `explain_install_plan` | What installing a skill involves, and the command that makes the real plan |
| `get_compatibility` | Which hosts it can be installed for, and whether a test was recorded |
| `get_revocation_status` | Whether the [signer you trust](trust.md) revoked or approved it. Without a signer the answer is `unknown`. |

Tools take skill ids from `search_skills` and digests. They take no URL, path or repository name. Unknown or malformed arguments are refused with a message the agent can act on.

## Safety

- **Descriptions come from publishers.** An agent reads them, so a hostile description could try to give it orders. Every successful answer starts with a `notice` that says they are untrusted data. Hidden characters are shown as codes, text is cut at 1,024 characters and lists at 50 entries. That doesn't make them safe. Keep your host's approval prompts on.
- Over stdio a message may have up to 1 MiB. Calls are answered one at a time.
- An unexpected failure gives a general error without paths or details. Over HTTP this also covers a missing or damaged catalog or trust file.
- It reads the registry folder and the trust file, and writes neither. It notices when the registry changes.

## Protocol versions

It speaks 2026-07-28, where each request names its version, and 2025-11-25, 2025-06-18 and 2025-03-26 with the `initialize` handshake. It has tools only: no resources, prompts, subscriptions or logging.

Version 2025-03-26 says that a server must accept several messages in one array. This one refuses arrays in every version, so that one request is one call. Later versions dropped them.

| Client | Tested on 2026-12-30, Linux | Result |
| --- | --- | --- |
| `@modelcontextprotocol/client` 2.6.0 | All six tools, over stdio, over HTTP and on 2026-12-31 through a TLS proxy, with 2026-07-28 and with 2025-11-25 | Works |
| Codex 0.180.0 | Connecting and listing tools, through `codex app-server` | Works, with 2026-07-28. A tool call by the model needs a signed-in account and was not tested. |
| Claude Code 2.1.358 | Connecting over stdio, with `claude mcp list` in an empty profile, on 2026-12-31 | Works. A tool call needs a signed-in account and was not tested. |
| ChatGPT and Claude on the web | | Not tested. They need a [public server](#run-it-for-others), which does not exist. |

## Run it for others

`--port` answers HTTP instead of stdin, at `/mcp`:

```sh
dbg-skills mcp --data /srv/dbg/catalog --port 8787 --public-host mcp.example.com
```

It listens on `127.0.0.1` only, so nothing outside the machine can reach it. To open it, a proxy with a TLS certificate has to forward `https://mcp.example.com/mcp` to it. [Host the catalog for others](hosting.md) has a ready setup with [Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) and containers, limits for each caller, and what to decide first.

What the server does by itself:

- answers only for the host name you give and for loopback names, and refuses requests from pages on other sites
- takes messages of up to 64 KiB, sends answers of up to 1 MiB, and closes a request that takes over 10 seconds to arrive
- answers 600 requests a minute for all callers together, then gives 429 with `Retry-After`
- works on 100 requests at a time, then gives 503
- answers `GET /healthz` while it runs, and `GET /readyz` while it can read the catalog. Both say one word. Keep them off the public address.
- keeps no sessions, sends no streams and writes no request log

What the proxy has to do:

- TLS, and limits per caller. This command counts all callers together. The [hosting setup](hosting.md#settings) counts them one by one.
- The well-known file that proves you own the domain, if a store asks for one.

Everyone can call it, because it has no sign-in. Put only sources in the catalog that you may list in public. The revocation answers use the trust file of the account that runs it. Run it as an account of its own that can read the catalog and not write it. A new catalog is picked up without a restart.

**It was tested behind a TLS proxy on one machine, not on a public address.** A public server is the owner's decision.
