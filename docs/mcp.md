# MCP server

`dbg-skills mcp` lets a coding agent look things up in your [local catalog](registry.md). It is a read-only [Model Context Protocol](https://modelcontextprotocol.io/specification/2026-07-28) server that a host starts on your machine and talks to over stdin and stdout.

It uses no network. It can't install, run or change anything, and it doesn't return the text of a skill.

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

- **Descriptions come from publishers.** An agent reads them, so a hostile description could try to give it orders. The server says that they are data, shows hidden characters as codes, and cuts text at 1,024 characters and lists at 50 entries. That doesn't make them safe. Keep your host's approval prompts on.
- A message may have up to 1 MiB. Calls are answered one at a time.
- An unexpected failure gives a general error without paths or details.
- It reads the registry folder and the trust file, and writes neither. It notices when the registry changes.

## Protocol versions

It speaks 2026-07-28, where each request names its version, and 2025-11-25, 2025-06-18 and 2025-03-26 with the `initialize` handshake. It has tools only: no resources, prompts, subscriptions or logging.

| Client | Tested on 2026-12-30, Linux | Result |
| --- | --- | --- |
| `@modelcontextprotocol/client` 2.6.0 | All six tools, with 2026-07-28 and with 2025-11-25 | Works |
| Codex 0.180.0 | Connecting and listing tools, through `codex app-server` | Works, with 2026-07-28. A tool call by the model needs a signed-in account and was not tested. |
| Claude Code 2.1.358 | | Not tested. It checks a server only in a folder that a person has trusted. |
| ChatGPT and Claude on the web | | They need a hosted server, which does not exist |

## Hosted variant

Planned, and blocked on the owner, because it needs a public deployment. See [Distribution](distribution.md#hosted-variant). The tools don't depend on stdio, so a hosted server can use the same ones. It would also need HTTPS, request limits per client, and a catalog that may be shown in public.
