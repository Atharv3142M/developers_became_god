# Hard labels for tune-597

These are the 20 requests where the two AI labelling passes disagree most. Please check them against the skill descriptions, and say which labels you would change. Nothing here has been checked by a person yet.

1. tune597-141 (contested: one pass says nothing fits)
   Request: How do I call the OpenAI Responses API with tool use from my Python app?
   Pass 1: openai-docs, openai-docs
   Pass 2: (nothing fits)

2. tune597-94 (overlap 33%)
   Request: Hard to reproduce latency regression on our search endpoint since last deploy, diagnose it step by step
   Pass 1: diagnosing-bugs, performance-optimization
   Pass 2: diagnosing-bugs, debugging-and-error-recovery

3. tune597-129 (overlap 33%)
   Request: Before touching anything, figure out whether this flaky failure is really caused by the cache layer
   Pass 1: diagnosing-bugs, systematic-debugging
   Pass 2: diagnosing-bugs, debugging-and-error-recovery

4. tune597-134 (overlap 33%)
   Request: Need regression tests around the webhook retry logic before we refactor it
   Pass 1: tdd, test-driven-development, test-driven-development
   Pass 2: test-driven-development

5. tune597-21 (overlap 50%)
   Request: We are planning a huge monorepo refactor that will take several agent sessions; map it out as decision tickets
   Pass 1: wayfinder, planning-and-task-breakdown
   Pass 2: wayfinder

6. tune597-37 (overlap 50%)
   Request: Our PR checks are failing in GitHub Actions; figure out what broke and fix the failing jobs
   Pass 1: gh-fix-ci, ci-cd-and-automation
   Pass 2: gh-fix-ci

7. tune597-38 (overlap 50%)
   Request: my dropdown menu cant be used with keyboard only and screen readers say nothing, pls look
   Pass 1: accessibility-engineering, frontend-ui-engineering
   Pass 2: accessibility-engineering

8. tune597-58 (overlap 50%)
   Request: Get the bindings, secrets and seed data in place so our Workers app answers a local request
   Pass 1: cloudflare-app-bootstrap
   Pass 2: cloudflare-app-bootstrap, workers-development

9. tune597-59 (overlap 50%)
   Request: Create a Neon database branch for a preview deploy and reset it from the parent later
   Pass 1: neon-postgres, neon-postgres, neon-postgres, neon-postgres
   Pass 2: neon-postgres, neon-postgres, neon, neon-postgres, neon, neon-postgres

10. tune597-66 (overlap 50%)
   Request: Deploy our Next.js app to Cloudflare Workers with a working build and config
   Pass 1: nextjs-on-cloudflare, frameworks-on-cloudflare
   Pass 2: nextjs-on-cloudflare

11. tune597-79 (overlap 50%)
   Request: Audit this SKILL.md for security and quality problems before we publish it
   Pass 1: auditing-skills
   Pass 2: auditing-skills, review-skill

12. tune597-95 (overlap 50%)
   Request: Show me the Pyroscope flame graph and the hottest CPU function in the last hour
   Pass 1: pyroscope
   Pass 2: pyroscope, profilecli-insights

13. tune597-97 (overlap 50%)
   Request: Expose our GraphQL API to AI agents through an MCP server
   Pass 1: apollo-mcp-server
   Pass 2: apollo-mcp-server, mcp-builder

14. tune597-98 (overlap 50%)
   Request: Plan the interface between our ingestion module and the reporting module before anyone writes code
   Pass 1: api-and-interface-design
   Pass 2: api-and-interface-design, codebase-design

15. tune597-102 (overlap 50%)
   Request: Run SQL against this large parquet file, group by region and count rows
   Pass 1: query
   Pass 2: query, chdb-sql

16. tune597-112 (overlap 50%)
   Request: Our Loki logs cost too much; audit the label strategy and tell me which labels to drop
   Pass 1: loki-label-analyzer, loki
   Pass 2: loki-label-analyzer

17. tune597-113 (overlap 50%)
   Request: Designing a public REST API for our billing module; I want stable versioning and clean module boundaries
   Pass 1: api-and-interface-design
   Pass 2: api-and-interface-design, codebase-design

18. tune597-115 (overlap 50%)
   Request: Break this spec into small ordered tasks with acceptance criteria I can verify one by one
   Pass 1: planning-and-task-breakdown, to-tickets
   Pass 2: planning-and-task-breakdown

19. tune597-122 (overlap 50%)
   Request: Stage, commit, push and open a pull request for the work on this branch in one go
   Pass 1: yeet, git-workflow-and-versioning
   Pass 2: yeet

20. tune597-142 (overlap 50%)
   Request: Write Postgres indexes for a Supabase table where lookups are slow
   Pass 1: supabase-postgres-best-practices
   Pass 2: supabase-postgres-best-practices, supabase

