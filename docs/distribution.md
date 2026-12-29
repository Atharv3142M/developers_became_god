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
- `npm run package` creates two ZIPs under `dist/`. The Claude ZIP contains its Claude manifest and shared skill. The OpenAI ZIP contains its portable and compatibility manifests and the shared skill. The same commit gives the same bytes on every platform. Test the archive from a fresh profile.
- Before an official submission, add final branding assets, support information and the required listing metadata. Confirm publisher identity, organization permissions, permitted release terms, host support, and the vendor's review requirements.
- The starter passes Claude's general manifest checks. Its directory-specific checks require a license and flag a missing icon. Choose the license with the repository owner before adding it. Use `claude plugin validate ./plugins/developers-became-god --profile directory` when preparing the release.
- For OpenAI, bundle the hosted MCP dependency on the initial submission if the intended listing will use it. A skills-only starter can be tested and distributed through GitHub now. An MCP-backed workspace import can be labeled desktop-only, so test ChatGPT web support through the intended release path. [OpenAI submission requirements](https://developers.openai.com/plugins/deploy/submission) · [Workspace import notes](https://help.openai.com/en/articles/20001504-importing-and-syncing-plugin-marketplaces-from-github)

## Hosted variant

The hosted plugin will expose registry search, version evidence and diffs through a read-only HTTPS MCP server. The local CLI owns project inspection, path changes, and transaction logs. ChatGPT web or Claude without a local checkout can still help choose a version; loading it into a coding agent uses that agent's install path. Keep hooks and local executable tooling out of the public OpenAI package. [OpenAI hook eligibility](https://developers.openai.com/plugins/build/plugins) · [Agent Plugins specification](https://agent-plugins.org/)
