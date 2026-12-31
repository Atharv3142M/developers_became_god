# Threat model

What DBG defends, against whom, and what it leaves open. It covers the scanner, the local registry, the installer, the local MCP server and the preview plugin. There is no hosted service. The rows about hosting cover the setup in [Host the catalog for others](hosting.md), which nobody runs yet. An AI agent wrote this and no outside reviewer has checked it.

## What is worth protecting

- The user's files, accounts and secrets, which a coding agent can reach.
- The exact match between what a person approved and what gets installed.
- The registry's history, and any list of revoked skills.
- The user's GitHub token.

## Who might attack

| Attacker | Can do |
| --- | --- |
| Skill publisher | Put anything in a repository: text, file names, manifests, huge files. Move branches and tags. |
| Someone who contributes to the user's project | Change the lock, the settings, installed skills and `skills-lock.json` |
| A website open in the user's browser | Send requests to local addresses |
| Someone on the network | Delay or block traffic. TLS protects the content. |
| Someone who replays old files | Offer an old plan, lock or signed list |

Trusted: the user's own account and machine, Node.js, GitHub's API, and TLS. If one of these is taken over, DBG does not help.

## Data flow

1. The scanner asks GitHub for a commit, its tree and its files. **Upstream bytes enter here.** Each file is checked against its Git id.
2. Scans, license reports and passports are JSON made from those bytes. They can be stored in the registry, which the local web page reads.
3. `plan` turns a scan into exact bytes at exact paths. **A person approves here.**
4. `apply` writes them into the skill folders. **From there a host such as Claude Code reads them with the user's rights.** DBG has no control after this point.

## Attacks and defences

| Attack | Defence | Left open |
| --- | --- | --- |
| A skill tells the agent to do harm | Passport checks point at suspicious lines. Scripts, hooks and pre-approved tools block an install unless the project allows them. | **The main risk.** Plain instructions can be harmful, and the checks are easy to avoid. Read a skill before use. |
| Code runs during a scan or install | Nothing from upstream is run, imported or rendered. A test checks that only the optional SkillSpector provider can start a program. | SkillSpector runs with the user's rights, outside a sandbox. |
| A path writes outside the skill folders | Unsafe paths, links, submodules and case clashes are refused, at the scan and again before writing. | Another program of the same user could swap a folder between check and write. |
| A name or text looks like something else | Install paths with invisible or text-reversing characters are refused. Project commands and passports print such characters as codes. | Look-alike letters from other alphabets. JSON output keeps names as written. |
| A tag moves to other code | The lock pins a commit and file hashes. A moved tag blocks an update. | |
| A repository name is taken over | Sources are compared by numeric id. | |
| A project's lock is altered | Every field and path is checked. Bytes must match, and scripts are looked for again in the real bytes. | A changed lock can still name another skill. `verify` finds changed files in CI, but not a lock and files changed together. Review lock changes like code. |
| A huge or awkward file stalls the scan | Limits on size, count and depth. Patterns are tested on repeated text. | |
| A scan corrupts the registry | Every field is checked before storage. Objects are named by their hash and never rewritten. | Someone who can write the folder can replace all of it. |
| A website reads the local catalog | Loopback only, `Host` is checked, read-only, strict content policy, upstream text is never turned into HTML. | Other programs on the machine can read it. |
| A skill's description gives orders to an agent that searches the catalog | The [MCP server](mcp.md) is read-only, starts every answer with a notice that the text is untrusted, shows hidden characters and cuts long text. | An agent can still be fooled. Keep the host's approval prompts on. |
| A website or a stranger reaches the HTTP mode of the MCP server | It listens on loopback, checks the host name and `Origin`, and limits size, time, request rate and requests at one time. Errors name no files. | It has no sign-in, and `dbg-skills mcp` counts all callers together. Limits per caller belong in the proxy. |
| A caller of a hosted server uses it up | Limits for each caller, for all together and for requests at one time. Late requests and large messages are cut off. | Many addresses at once can still fill the limit for all. |
| A caller invents its address to get around the limit | `X-Forwarded-For` counts only from the proxy that the operator named, and is read from the right. | A wrong list of proxies breaks this. |
| A hosted server is taken over | It has a read-only disk and catalog, no extra rights and no route to the internet. The GitHub token goes only to the refresh job. | A hole in Docker or the kernel. |
| The token leaks | It goes only to GitHub's API and never into errors or output. Redirects to another host are refused. | A token in the environment is visible to other programs the user runs. |
| A URL in a skill is fetched | Never. Only GitHub addresses built from checked parts are used. | |
| An old list hides a revocation | Signed versions only go up, and revocations are kept for good. See [trust](trust.md). | Nobody publishes a list yet. Deleting the trust file forgets it. |
| An install is interrupted | A journal restores the old or the new state. | Power loss on some file systems. |
| DBG's own supply chain | No runtime dependencies. Pinned CI actions with read-only rights. `npm audit` in CI. | No signed releases or build provenance, because there is no release. |

## Not covered

- What a host does with a skill, or what a host's own marketplace installs.
- Skills installed by other tools.
- Private repositories. The scanner refuses them.

Report a problem as described in [SECURITY.md](../SECURITY.md).
