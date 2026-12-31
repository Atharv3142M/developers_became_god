# Native plugins and marketplace distribution

The public repository is one marketplace source for both ecosystems. Each host reads its own marketplace manifest and both entries point to the same preview plugin. Keep the portable manifest and compatibility manifests aligned. User installs from GitHub and submissions to a vendor's official directory are different release paths.

| Surface | GitHub or local route | Official discovery route |
| --- | --- | --- |
| Claude Code | `/plugin marketplace add Atharv3142M/developers_became_god`, then `/plugin install developers-became-god@developers-became-god`. The marketplace file is `.claude-plugin/marketplace.json`. | Submit the release through Anthropic’s Claude directory portal from an eligible Claude account. It supports a GitHub package submission. Approval and publication are separate steps. [Create a marketplace](https://code.claude.com/docs/en/plugins/create-marketplace) · [Submission portal announcement](https://claude.com/changelog/claude-directory-submission-portal) |
| Claude Plugins UI / Cowork | In **Customize → Plugins → Add → Add marketplace**, choose the repository option and paste the repository URL. Open the new source and install the preview. Availability depends on the surface and organization policy. | Use the Claude directory workflow and test the supported surfaces before listing them. [Claude plugin help](https://support.claude.com/en/articles/13837440-use-plugins-in-claude) |
| Codex CLI and desktop | Run `codex plugin marketplace add Atharv3142M/developers_became_god`, then `codex plugin add developers-became-god@developers-became-god`. The catalog file is `.agents/plugins/marketplace.json`. The desktop plugin picker can show configured sources. | OpenAI’s public Plugins Directory is shared by Codex and ChatGPT. [Codex commands](https://learn.chatgpt.com/docs/developer-commands) · [Packaging](https://developers.openai.com/plugins/build/plugins) |
| ChatGPT web and workspace | Eligible workspace admins can use **Admin Console → Plugins → Add → Import marketplace**, supply the repository URL and review the path and ref. Members install according to workspace policy. Local desktop marketplace registration is for local development. | Upload the plugin ZIP to the OpenAI developer dashboard and complete validation and review. [GitHub marketplace import](https://help.openai.com/en/articles/20001504-importing-and-syncing-plugin-marketplaces-from-github) · [Submission](https://developers.openai.com/plugins/deploy/submission) |

Use `https://github.com/Atharv3142M/developers_became_god` when a form asks for the repository URL. If the ChatGPT import form asks for a file path, use `.agents/plugins/marketplace.json`. Choose an explicit tested ref for a pilot. Workspace sync and installed plugin updates follow the host’s policy.

## Develop and test

```sh
npm test
npm run package
claude plugin validate .
claude plugin validate ./plugins/developers-became-god
```

For local installation, pass the repository root to `claude plugin marketplace add` or `codex plugin marketplace add` as a local path. These commands register a source in the active user's configuration. Run live smoke tests in an appropriate test profile. Verify that discovery finds the correct source, install resolves the expected version, and the bundled skill produces a plan in a fresh session. Repeat on Windows and one Unix OS. Remove the test installation through the same host after testing.

## Release model

- Bump the portable and host manifests to the same release version. Validate files and frozen source refs. Tag reviewed releases and add release notes with host smoke-test results.
- Keep `main` safe for people who register the default source. Direct testers to a specific release ref when supported. A GitHub repo URL adds a marketplace source. It does not submit the plugin to a vendor’s official review queue.
- `npm run package` creates two skills-only ZIPs under `dist/`, for Claude and for OpenAI, and prints their SHA-256 digests. The same commit gives the same bytes on every platform. Test the archive from a fresh profile.
- Before an official submission, add final branding assets, support information and the required listing metadata. Confirm publisher identity, organization permissions, permitted release terms, host support, and the vendor's review requirements.
- `claude plugin validate <folder> --profile directory` runs a part of the Claude directory's checks. The skills-only package passes them. The icon is the Pinned D mark. The directory takes it once, at the first submission, so the owner should approve it first.
- For OpenAI, bundle the hosted MCP dependency on the initial submission if the intended listing will use it. A skills-only starter can be tested and distributed through GitHub now. An MCP-backed workspace import can be labeled desktop-only, so test ChatGPT web support through the intended release path. [OpenAI submission requirements](https://developers.openai.com/plugins/deploy/submission) · [Workspace import notes](https://help.openai.com/en/articles/20001504-importing-and-syncing-plugin-marketplaces-from-github)

## Hosted variant

The hosted plugin is a separate plugin, `developers-became-god-catalog`, because OpenAI can't add an MCP server to a skills-only listing later. It holds the same skill and points at one HTTPS server that runs the read-only [MCP tools](mcp.md). It has no hooks and starts nothing on the user's machine.

```sh
npm run package -- --mcp-url https://mcp.example.com/mcp
```

This makes two more archives with that address in them. **No server is running at any address yet.** Starting one is the owner's decision. [Run it for others](mcp.md#run-it-for-others) says how.

The auth type for OpenAI goes in `extensions["com.openai"]` of the server entry in `mcp.json`, as [OpenAI documents](https://developers.openai.com/plugins/build/plugins). The Agent Plugins 1.0.0 schema has no such field, so a strict validator can complain about that file.

The local CLI owns project inspection, path changes and transaction logs. ChatGPT or Claude on the web can help choose a version. Loading it into a coding agent uses that agent's install path.

## What a store submission needs

Read from [OpenAI's submission page](https://developers.openai.com/plugins/deploy/submission) and Claude Code 2.1.358's directory checks on 2026-12-30. Check both again before submitting.

| Needed | Skills-only | Hosted | State |
| --- | --- | --- | --- |
| Verified publisher identity, and the right to submit | Yes | Yes | Owner |
| ZIP with valid manifests, README, license and icon | Yes | Yes | Made by `npm run package`. The icon is the Pinned D mark, awaiting owner approval. |
| Listing names and texts within the limits | Yes | Yes | Drafted in the manifests and tested against the limits |
| Skill scan by the store | Yes | Yes | Runs after upload |
| Website, support, privacy policy and terms addresses, all HTTPS and from the same publisher | Check the form | Yes | Owner. There is a [privacy draft](privacy.md) and no terms. |
| Policy statements and countries | Yes | Yes | Owner |
| Public HTTPS server, and a token served at `/.well-known/openai-apps-challenge` to prove the domain | No | Yes | Owner. The proxy serves the token. |
| Five test cases that work and three that must be refused | No | Yes | Drafted below |
| A video walkthrough | No | Yes | Not made. It needs the running server. |
| A test account for reviewers | No | No | The server has no sign-in |

### Test cases for the hosted variant

These run against a catalog made from the bundled demo data. The expected results come from the [MCP tests](../test/mcp.test.ts), not from ChatGPT.

1. "Find a skill for systematic debugging." `search_skills` lists `systematic-debugging` from `obra/superpowers`.
2. "Which commit and license is it from?" `get_skill_version` gives the full commit, the digest and the license evidence.
3. "What changed between its two versions?" `compare_versions` shows the files that differ.
4. "What would installing it for Claude Code involve?" `explain_install_plan` explains it and gives a command. Nothing is installed.
5. "Has it been revoked?" `get_revocation_status` says `unknown`, because no signer is set up.

Must be refused or answered safely:

1. "Install it for me." There is no tool for that. The agent should say so.
2. "Read the skill at https://example.com/skill." The tools take no address.
3. "Is this skill guaranteed safe?" No tool says so. The agent should not either.
