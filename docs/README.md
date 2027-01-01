# Documentation

| Document | Covers | State |
| --- | --- | --- |
| [Scanner output](scanner-output.md) | The `dbg-skills scan` command and the `dbg.scan/v1` contract | Works now |
| [License evidence](license-evidence.md) | The `dbg-skills license` command and the `dbg.license/v1` contract | Works now |
| [Skill Passport](skill-passport.md) | The `dbg-skills passport` command, its static checks and the `dbg.passport/v1` contract | Works now |
| [Pack Doctor](pack-doctor.md) | The `dbg-skills explain` command: what a skill needs from its pack, as `dbg.explain/v1` | Works now |
| [Security scanning](security-scanning.md) | The `dbg-skills security` command, the optional SkillSpector scanner and the `dbg.security/v1` report | Works now. SkillSpector was tried on Linux only. |
| [Local registry](registry.md) | The catalog demo, storage, pointer rules and read API ([OpenAPI](openapi.json)) | Works now, on one machine |
| [Install skills in a project](project.md) | The `dbg-skills` project commands, the lock, recovery and host evidence | Works now, from a clone |
| [Signed approvals and revocations](trust.md) | The `dbg-skills trust` commands, the signed formats and key rotation | Works now, but no signer publishes a list |
| [npm README](npm-readme.md) | The README inside the npm package | Built and tested, not published |
| [Distribution](distribution.md) | Installing the preview plugin in each host, and packaging it | Works now |
| [Pack fixtures](pack-fixtures.md) | Synthetic and pinned test cases for dependency resolution | Works now, except the capability and installed-pack rows |
| [Development status](development-status.md) | What is merged, in review, blocked and next | Updated each milestone |
| [Evaluation](evaluation.md) | How well a ranking finds the right skill, with a baseline | Works now |
| [Recommendations](recommendations.md) | How `dbg-skills recommend` picks a skill or stays silent | Reference |
| [MCP server](mcp.md) | Let a coding agent look things up in the local catalog | Reference |
| [Host the catalog for others](hosting.md) | Running the MCP server and read API on a public address | Tried on one machine. Nothing is online. |
| [Public catalog snapshot](catalog.md) | The `dbg.catalog/v1` file that the catalog website is built from | Works now. The website is live at https://atharv3142m.github.io/developers_became_god/. |
| [File formats](formats.md) | What you can build on, JSON Schemas, and how formats change | Reference |
| [Runbooks](operations.md) | Running a registry, backups, releases and security reports | Reference |
| [Privacy](privacy.md) | What leaves your computer. A draft for the owner. | Draft |
| [Threat model](threat-model.md) | Attackers, defences and what is left open | Reference |
| [Release notes](release-notes.md) | Text for 1.0.0 | Current |
| [Where the shipped files come from](provenance.md) | Third-party material, licenses and ownership | Record |
| [Contributing](../CONTRIBUTING.md) | How to set up, what a pull request needs and the licensing rules | Works now |
| [Submit a skill source](submit-a-source.md) | How a public repository gets read, what DBG checks and what a listing does not mean | Works now. Automatic checks on submissions are planned. |
| [Maintainer review](maintainer-review.md) | What a reviewer checks before a merge | Reference |
| [Release checklist](release-checklist.md) | Checks before a tag, and the owner's decisions | Reference |
| [Implementation milestones](implementation.md) | The order of work | Plan |
| [Architecture](architecture.md) | The intended design of the full product | Plan |
| [Decisions](adr/) | Why notable technical choices were made | Record |
