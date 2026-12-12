# Planning reference

| Task signal | Starting point | Evidence to check |
| --- | --- | --- |
| Reproducible defect and a need for a debugging workflow | [Superpowers](https://github.com/obra/superpowers) | Whether the debugging skill can load its verification dependency on the user's target host or needs the native pack |
| Review of a React performance change | [Vercel Agent Skills](https://github.com/vercel-labs/agent-skills) | Exact skill path, affected React or Next.js surface, and an available performance verifier |
| Remotion-specific rendering or composition work | [Remotion skills](https://github.com/remotion-dev/skills) | Exact package, version, required files, and fit for the requested change |

Treat these as research starting points. When the user gives a different upstream, inspect its manifest, skill directory, references and install docs. Describe the proposed unit, why it fits, verified host support, and any requirements that are still unknown. Report an already-installed equivalent when local evidence is available. Ordinary work can proceed without a recommendation.
