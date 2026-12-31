# Host the catalog for others

How to run the [MCP server](mcp.md) and the [read API](registry.md#read-api) on a public address. **Nothing is online today, and the local tools don't need it.** Opening a server is the owner's decision. The last section lists what to decide.

A host is needed only for clients that can't start a program on the user's machine, such as ChatGPT and Claude on the web.

## What runs

```text
internet ── 443 ──> proxy (Caddy, TLS) ──> app (MCP and read API) ──> catalog, read-only
                                           refresh job ──> GitHub ──> catalog
```

[`deploy/compose.yaml`](../deploy/compose.yaml) describes it for one machine with Docker:

- **proxy** gets a certificate by itself. It passes on `/mcp` and `/v1/`, and answers 404 to everything else, including the health checks.
- **app** can only read the catalog, and has no route to the internet. Each caller gets 60 requests a minute.
- **refresh** is a job that you put on a schedule. Only it can write the catalog and reach GitHub.

All three run without extra rights, on a read-only disk and with limits on memory and processes. In the trial below the app used 26 MB of memory and the proxy 17 MB.

## Try it on your machine

Without Docker, this starts the servers behind a small TLS proxy and checks them. It also tries a refresh, a stop, a crash, a damaged catalog and a restore:

```sh
node scripts/staging-check.ts
```

With the real proxy and containers. Only your own machine can reach them:

```sh
export DBG_PUBLIC_HOST=mcp.example.com
alias stage='docker compose -f deploy/compose.yaml -f deploy/compose.staging.yaml'
stage run --rm refresh node src/cli.ts registry demo --no-serve --data /data
stage up -d --build
stage exec -T proxy cat /data/caddy/pki/authorities/local/root.crt > staging-ca.pem
node scripts/staging-check.ts --url https://mcp.example.com --ca staging-ca.pem --connect 127.0.0.1:8443 --limits
stage down --volumes
```

`down --volumes` deletes the trial catalog.

### What was tried

On 2026-12-31, on one Linux machine with Docker 29.10.2, Caddy 2 and the bundled demo catalog:

| Tried | Result |
| --- | --- |
| The check above, through Caddy | Passed: certificate, all six tools, an older client, refusals, hidden health checks, and the limit for one caller that invents addresses |
| `@modelcontextprotocol/client` 2.6.0 through Caddy, with 2026-07-28 and 2025-11-25 | All six tools work. A web address instead of an id and an unknown tool are refused. |
| Stop, crash and start of the app | A stop ends with code 0. After a crash Docker starts it again. |
| A source withdrawn and brought back while the app runs | Shows without a restart |
| A backup restored into a new volume | The catalog reads |
| Reaching the internet or writing a file from the app | Not possible |

**Not tried:** a public address, a certificate from a public authority, many callers for a long time, a refresh from GitHub inside the container, an Arm machine, and any provider below.

## Settings

`src/mcp/serve.ts` reads these variables. An unknown name that starts with `DBG_` stops the start, so that a misspelt limit is noticed.

| Name | Default | Meaning |
| --- | --- | --- |
| `DBG_DATA` | needed | The catalog folder |
| `DBG_PUBLIC_HOST` | needed | The public name, without `https://` |
| `DBG_LISTEN` | `127.0.0.1` | The address to listen on. It has no TLS, so only the proxy may reach it. |
| `DBG_MCP_PORT`, `DBG_API_PORT` | `8787`, off | One port for each server |
| `DBG_TRUSTED_PROXIES` | none | Addresses or ranges whose `X-Forwarded-For` is believed. Name only your own proxy: anyone in the list can invent callers. |
| `DBG_CLIENT_REQUESTS_PER_MINUTE` | `60` | For one caller. Off without trusted proxies. An IPv6 /64 counts as one caller. |
| `DBG_REQUESTS_PER_MINUTE` | `600` | For all callers together, for each server |
| `DBG_MAX_CONCURRENT` | `100` | Requests worked on at one time |
| `DBG_REQUEST_TIMEOUT_SECONDS` | `10` | How long a request may take to arrive |
| `DBG_STOP_SECONDS` | `8` | How long a stop waits for running requests |
| `DBG_LOG` | `off` | `on` writes one line for each request: time, tool, status, duration, and the address cut to its /24 or /48. No search words. |

Compose also reads `DBG_SOURCES`, the path of your source list, and `DOMAIN_CHALLENGE`, the text that a store wants at `/.well-known/openai-apps-challenge`. `GITHUB_TOKEN` goes only to the refresh job. Give it no scopes and don't write it into a file in the repository.

## Go live

Only after the owner's yes.

1. Point the domain at the machine. Open ports 80 and 443, and nothing else apart from your own way in.
2. Set `DBG_PUBLIC_HOST` and `DBG_SOURCES`. List only sources that you may show in public.
3. Fill the catalog with `docker compose -f deploy/compose.yaml run --rm refresh`. It ends with code 3 if a source failed.
4. Start with `docker compose -f deploy/compose.yaml up -d --build`.
5. Run `node scripts/staging-check.ts --url https://<name>` from another machine.
6. Turn on `DBG_LOG` for a moment and call it from two networks. If both show the same address, Docker hides the callers, and they share one limit. Fix that before you announce the server.
7. Put the refresh on a schedule, once a day for example, and a [backup](operations.md#back-up-and-restore) before it.
8. Let a monitor outside the machine call `tools/list`, and tell a person when it fails.

**Update:** check out the new version and repeat step 4. The old app answers until the new one starts, then callers get 502 for a few seconds. **Go back:** check out the old version and repeat step 4. If the old version refuses the catalog, restore the backup from before the update. **Take it offline:** `docker compose -f deploy/compose.yaml down` keeps the catalog.

If a refresh was killed, the next one can say that the registry is in use. When none is running, delete `writer.lock` in the catalog.

## Where it could run

It needs one small machine that is always on, a few hundred megabytes of memory and a disk that survives a restart. Prices and limits were read on 2026-12-31 and change often: check them again. No account was made and nothing was tried there.

| Option | Cost | Fits | Watch out for |
| --- | --- | --- | --- |
| [Hetzner](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/) CX23 | €5.49 a month without VAT | `compose.yaml` as it is | The price rose from €3.99 in June 2026 |
| [Google Cloud](https://docs.cloud.google.com/free/docs/free-cloud-features) e2-micro | Free within limits, in three US regions | `compose.yaml` as it is, with little memory to spare | Needs a billing account. Only 1 GB of outbound data is free, and more is billed. The page doesn't say whether the public address is free. |
| [Oracle](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm) Always Free Arm | Free: 2 cores, 12 GB of memory, 10 TB outbound | `compose.yaml` as it is | It may take back a machine that is mostly idle for 7 days, and this one would be |
| [Fly.io](https://fly.io/pricing?view=full) | Free plan with $5 of use a month, once a card is added. A 512 MB machine is [listed at $3.69](https://docs.fly.io/about/pricing/). | Its own proxy, so it needs another setup | After the $5 it moves to paid use without a cap |
| [Google Cloud Run](https://cloud.google.com/run/pricing?hl=en) | Free up to 2 million requests a month, within limits on computing time | No disk. The catalog would have to be built into the image. | Its own domain feature is a [preview](https://docs.cloud.google.com/run/docs/mapping-custom-domains), and the recommended way is a load balancer |
| [Render](https://render.com/docs/free) free | Free | No disk | Sleeps after 15 minutes and takes about a minute to wake. Render says not to use it for production. |

**Recommended: a small machine at a fixed price, such as the first row.** It is the only option here that runs the tested setup, stays on, and can't send a surprise bill for the machine. The free Google machine is good enough for a trial.

A free plan can end or shrink at any time. Moving is easy: the catalog is one folder, and the rest is in this repository.

## What it would collect

Callers send search words, skill ids and digests, and their address. The app keeps the address in memory for up to a minute to count requests. It writes no log unless `DBG_LOG` is on, and Caddy's access log is off. Docker keeps at most 30 MB of logs for each container. The hosting company sees the traffic too. The [privacy text](privacy.md#a-hosted-catalog) has to say this before a server opens.

## Decisions for the owner

1. **Whether to host at all.** The local MCP server works without it, so 1.0.0 doesn't depend on it.
2. Which provider, on whose account, and the monthly cost.
3. The domain name. It adds a yearly price.
4. Who gets the alerts, and a public contact for problems and for publishers who want to be left out.
5. The privacy text and terms, with the operator's name.
6. Which sources to show in public.
7. Whether to list it in a store, which needs the server first. See [Distribution](distribution.md#what-a-store-submission-needs).
